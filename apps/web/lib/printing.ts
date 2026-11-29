import QRCode from "qrcode";
import type { PaperState, PrintJobStatus, PrintPayload, ReceiptDocument, TerminalPrinterSettings } from "@petropro/shared-types";
import { api, ApiError } from "./api";

/** Sent after anything that may have moved continuous paper, so a paper indicator can look again. */
export const PAPER_CHANGED = "petropro-paper-changed";
/** The first bridge that keeps track of continuous paper. */
const PAPER_BRIDGE_VERSION = [1, 1, 0];

/**
 * Why a print didn't go through. "failed": nothing reached the printer, so trying again is safe.
 * "uncertain": it may have printed, so nothing should send it again until someone looks.
 */
export class PrintDeliveryError extends Error {
  constructor(
    message: string,
    readonly outcome: "failed" | "uncertain",
    /** "paper_unknown": the bridge won't print on continuous paper until the cashier checks it. */
    readonly code?: string,
  ) {
    super(message);
  }
}

/** What a successful delivery did to continuous paper, when the bridge reported it. */
export interface DeliveryResult {
  lead_heading?: boolean;
  paper?: PaperState;
}

const TERMINAL_KEY = "petropro.print.terminal";
const BRIDGE_KEY = "petropro.print.bridge";
const REPORTS_KEY = "petropro.print.reports";
const FAILED_KEY = "petropro.print.failed";
const MAX_FAILED = 10;
const BRIDGE_TIMEOUT_MS = 40_000;

/** Common BLE services that Bluetooth thermal printers expose for writing raw bytes. */
const BLUETOOTH_SERVICES = [0x18f0, "e7810a71-73ae-499d-8c15-faa9aef0c3f2", "49535343-fe7d-4ae5-8fa9-9fafd205e455"];
const BLUETOOTH_CHUNK = 180;
const USB_CHUNK = 16384;
const USB_PRINTER_CLASS = 7;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private windows and full storage. Printing still works, only recovery after a restart doesn't.
  }
}

/** Identifies this browser as a billing terminal, so each can have its own printer. */
export function getTerminalId(): string {
  let id = readJson<string | null>(TERMINAL_KEY, null);
  if (!id) {
    id = crypto.randomUUID();
    writeJson(TERMINAL_KEY, id);
  }
  return id;
}

export interface BridgeConfig {
  url: string;
  token: string;
}

/** Kept on this device only, because the token is what lets a page reach this computer's printers. */
export function getBridgeConfig(): BridgeConfig {
  return readJson<BridgeConfig>(BRIDGE_KEY, { url: "http://127.0.0.1:9147", token: "" });
}

/** A token copied from the bridge's console often brings a space or line break along, which the
 *  password-style field hides. No real token contains whitespace. */
export function saveBridgeConfig(config: BridgeConfig): void {
  writeJson(BRIDGE_KEY, { url: config.url.trim(), token: config.token.replace(/\s+/g, "") });
}

function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const NOT_ANSWERING =
  "The print bridge isn't answering on this computer. Check that it's running, and that this site is allowed Local network access in Chrome's site settings.";

async function callBridge(path: string, init: RequestInit = {}): Promise<Response> {
  const { url, token } = getBridgeConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BRIDGE_TIMEOUT_MS);
  try {
    return await fetch(`${url}${path}`, {
      ...init,
      signal: controller.signal,
      headers: { ...init.headers, "Content-Type": "application/json", "X-Bridge-Token": token.replace(/\s+/g, "") },
    });
  } catch {
    // A request that was sent but never answered may have printed. One that couldn't connect didn't.
    if (controller.signal.aborted) {
      throw new PrintDeliveryError("The print bridge took too long to answer. The bill may still have printed: check the printer.", "uncertain");
    }
    throw new PrintDeliveryError(NOT_ANSWERING, "failed");
  } finally {
    clearTimeout(timer);
  }
}

export async function checkBridge(): Promise<{ version: string; printers: string[] }> {
  const health = await callBridge("/health");
  if (!health.ok) throw new Error(((await health.json().catch(() => null)) as { error?: string } | null)?.error ?? "The bridge refused this site");
  const { version } = (await health.json()) as { version: string };
  const list = await callBridge("/printers");
  if (!list.ok) throw new Error(((await list.json().catch(() => null)) as { error?: string } | null)?.error ?? "The bridge refused the token");
  return { version, printers: ((await list.json()) as { printers: string[] }).printers };
}

function versionAtLeast(version: string, wanted: number[]): boolean {
  const parts = version.split(".").map((p) => Number.parseInt(p, 10) || 0);
  for (let i = 0; i < wanted.length; i++) {
    if ((parts[i] ?? 0) !== wanted[i]) return (parts[i] ?? 0) > wanted[i];
  }
  return true;
}

let paperBridgeChecked = false;
/** An older bridge would print a continuous bill without ever adding the first heading. */
async function requirePaperBridge(): Promise<void> {
  if (paperBridgeChecked) return;
  const health = await callBridge("/health");
  const version = health.ok ? ((await health.json()) as { version?: string }).version ?? "" : "";
  if (!versionAtLeast(version, PAPER_BRIDGE_VERSION)) {
    throw new PrintDeliveryError(
      `The print bridge on this computer (${version || "unknown version"}) is too old for continuous paper. Copy the new apps/print-bridge folder to it and restart it.`,
      "failed",
    );
  }
  paperBridgeChecked = true;
}

/** Continuous dot-matrix paper whose heading the print bridge keeps track of. */
export function isContinuous(settings: Pick<TerminalPrinterSettings, "printer_type" | "continuous_paper" | "connection">): boolean {
  return settings.printer_type === "dot_matrix" && settings.continuous_paper && (settings.connection === "bridge_usb" || settings.connection === "bridge_lan");
}

/** The physical printer, as the bridge names it. An A4 printer goes through its Windows driver. */
export function bridgeTarget(settings: TerminalPrinterSettings): Record<string, unknown> {
  if (settings.connection === "bridge_lan") return { type: "lan", host: settings.host, port: settings.port };
  return { type: settings.printer_type === "a4" ? "windows_text" : "usb", printer: settings.windows_printer };
}

async function bridgeError(res: Response, fallback: string): Promise<PrintDeliveryError> {
  const body = (await res.json().catch(() => null)) as { error?: string; outcome?: string; code?: string } | null;
  // Bridge 1.1 says which it was. A bridge before 1.1 doesn't, and its failures are read as before:
  // failed, retryable. Only an explicit "uncertain" stops a retry until the cashier checks.
  const outcome = body?.outcome === "uncertain" ? "uncertain" : "failed";
  return new PrintDeliveryError(body?.error ?? fallback, outcome, body?.code);
}

async function sendViaBridge(payload: PrintPayload, jobKey: string | null): Promise<DeliveryResult> {
  const { settings } = payload;
  const continuous = Boolean(payload.paper) && isContinuous(settings);
  if (continuous) await requirePaperBridge();
  const res = await callBridge("/print", {
    method: "POST",
    body: JSON.stringify({
      job_key: jobKey,
      target: bridgeTarget(settings),
      data_base64: payload.escpos_base64,
      ...(settings.printer_type === "a4" ? { text: payload.text } : {}),
      ...(continuous ? { paper: { lead_base64: payload.paper!.heading_base64 } } : {}),
    }),
  });
  if (!res.ok) {
    if (continuous) window.dispatchEvent(new Event(PAPER_CHANGED));
    throw await bridgeError(res, "The print bridge couldn't print this");
  }
  const result = (await res.json().catch(() => ({}))) as DeliveryResult;
  if (continuous) window.dispatchEvent(new Event(PAPER_CHANGED));
  return result;
}

/** Where the heading for the next bill stands on this terminal's continuous paper. */
export async function paperStatus(settings: TerminalPrinterSettings): Promise<PaperState> {
  const res = await callBridge("/paper", { method: "POST", body: JSON.stringify({ action: "status", target: bridgeTarget(settings) }) });
  if (!res.ok) throw await bridgeError(res, "The print bridge couldn't read the paper position");
  return ((await res.json()) as { paper: PaperState }).paper;
}

/**
 * Prepares or corrects the paper. "prepare" prints the outlet heading on fresh paper; "ruler" prints
 * the calibration ruler; "mark_ready" and "reset" only record what the cashier sees. None of these
 * is a bill: the bytes come from POST /print/paper, which creates nothing.
 */
export async function paperAction(settings: TerminalPrinterSettings, action: "prepare" | "ruler" | "mark_ready" | "reset", dataBase64?: string): Promise<PaperState> {
  await requirePaperBridge();
  try {
    const res = await callBridge("/paper", {
      method: "POST",
      body: JSON.stringify({ action, target: bridgeTarget(settings), ...(dataBase64 ? { data_base64: dataBase64 } : {}) }),
    });
    if (!res.ok) throw await bridgeError(res, "The print bridge couldn't do that");
    return ((await res.json()) as { paper: PaperState }).paper;
  } finally {
    window.dispatchEvent(new Event(PAPER_CHANGED));
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any -- WebUSB and Web Bluetooth aren't in TypeScript's DOM types */
async function sendViaWebUsb(bytes: Uint8Array): Promise<void> {
  const usb = (navigator as any).usb;
  if (!usb) throw new Error("This browser can't reach USB printers directly. Use Chrome or Edge, or the print bridge.");
  const [known] = await usb.getDevices();
  const device = known ?? (await usb.requestDevice({ filters: [{ classCode: USB_PRINTER_CLASS }] }));
  await device.open();
  try {
    if (!device.configuration) await device.selectConfiguration(1);
    let interfaceNumber: number | null = null;
    let endpointNumber: number | null = null;
    for (const iface of device.configuration.interfaces) {
      for (const alternate of iface.alternates) {
        const out = alternate.endpoints.find((e: any) => e.direction === "out");
        if (alternate.interfaceClass === USB_PRINTER_CLASS && out && endpointNumber === null) {
          interfaceNumber = iface.interfaceNumber;
          endpointNumber = out.endpointNumber;
        }
      }
    }
    if (interfaceNumber === null || endpointNumber === null) throw new Error("That USB device isn't a printer this browser can use.");
    await device.claimInterface(interfaceNumber);
    let sentAny = false;
    try {
      for (let at = 0; at < bytes.length; at += USB_CHUNK) {
        const result = await device.transferOut(endpointNumber, bytes.subarray(at, at + USB_CHUNK));
        if (result.status !== "ok") throw new Error("The printer stopped accepting data.");
        sentAny = true;
      }
    } catch (err) {
      // Part of the receipt may be on the paper. Sending it all again could print it twice.
      if (sentAny) throw new PrintDeliveryError(`${err instanceof Error ? err.message : "The printer stopped"} Part of it may have printed: check the printer.`, "uncertain");
      throw err;
    } finally {
      await device.releaseInterface(interfaceNumber);
    }
  } finally {
    await device.close();
  }
}

let bluetoothWriter: any = null;

async function sendViaBluetooth(bytes: Uint8Array): Promise<void> {
  const bluetooth = (navigator as any).bluetooth;
  if (!bluetooth) throw new Error("This browser can't use Bluetooth printers. Use Chrome on Android or a computer.");
  if (!bluetoothWriter?.service?.device?.gatt?.connected) {
    const device = await bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLUETOOTH_SERVICES });
    const server = await device.gatt.connect();
    bluetoothWriter = null;
    for (const service of await server.getPrimaryServices()) {
      for (const characteristic of await service.getCharacteristics()) {
        if (!bluetoothWriter && (characteristic.properties.write || characteristic.properties.writeWithoutResponse)) bluetoothWriter = characteristic;
      }
    }
    if (!bluetoothWriter) throw new Error("That Bluetooth device doesn't accept print data.");
  }
  for (let at = 0; at < bytes.length; at += BLUETOOTH_CHUNK) {
    const chunk = bytes.subarray(at, at + BLUETOOTH_CHUNK);
    try {
      if (bluetoothWriter.properties.writeWithoutResponse) await bluetoothWriter.writeValueWithoutResponse(chunk);
      else await bluetoothWriter.writeValueWithResponse(chunk);
    } catch (err) {
      if (at > 0) throw new PrintDeliveryError("The Bluetooth printer disconnected partway. Part of the receipt may have printed: check the printer.", "uncertain");
      throw err;
    }
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

async function receiptHtml(doc: ReceiptDocument, payload: PrintPayload): Promise<string> {
  const { settings } = payload;
  const fontMm = Math.min(settings.printable_mm, settings.paper_mm) / doc.width / 0.6;
  const rows: string[] = [];
  for (const block of doc.blocks) {
    if (block.kind === "rule") rows.push(`<div>${"-".repeat(doc.width)}</div>`);
    else if (block.kind === "logo") {
      if (payload.logo_preview) rows.push(`<div class="c"><img class="logo" src="${payload.logo_preview}" alt="" /></div>`);
    } else if (block.kind === "qr") {
      rows.push(`<div class="c"><img class="qr" src="${await QRCode.toDataURL(block.data, { margin: 1, width: 240 })}" alt="" /></div>`);
    } else {
      const classes = [block.align === "center" ? "c" : block.align === "right" ? "r" : "", block.bold ? "b" : "", block.double ? "d" : ""].join(" ");
      rows.push(`<div class="${classes}">${escapeHtml(block.text)}</div>`);
    }
  }
  // Thermal: a roll exactly the paper's width. A4: a sheet with margins. Dot-matrix: 10 characters per
  // inch, as the printer's own font prints. The page itself is the printer driver's business.
  const page =
    settings.printer_type === "a4"
      ? `@page { size: A4; margin: 12mm; } body { width: auto; padding: 0; font: 10pt/1.3 "Courier New", Courier, monospace; }`
      : settings.printer_type === "dot_matrix"
        ? `@page { margin: 0; } body { width: ${(doc.width / 10).toFixed(2)}in; padding: 0; font: 12pt/1.25 "Courier New", Courier, monospace; }`
        : `@page { size: ${settings.paper_mm}mm auto; margin: 0; } body { width: ${settings.printable_mm}mm; margin: 0 auto; padding: 2mm 0; font: ${fontMm.toFixed(3)}mm/1.25 "Courier New", Courier, monospace; }`;
  return `<!doctype html><html><head><title>Receipt</title><style>
    html, body { margin: 0; padding: 0; background: #fff; color: #000; }
    ${page}
    div { white-space: pre; }
    .c { text-align: center; } .r { text-align: right; } .b { font-weight: bold; } .d { font-size: 2em; }
    .logo { width: ${Math.min(settings.printable_mm, payload.logo_width_mm ?? 40)}mm; } .qr { width: 30mm; margin-top: 2mm; }
  </style></head><body>${rows.join("")}</body></html>`;
}

/** Opens the system print dialog. It can't report whether paper came out, only that the dialog opened. */
export async function printViaBrowser(payload: PrintPayload): Promise<void> {
  const html = await receiptHtml(payload.document, payload);
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  frame.title = "Receipt";
  document.body.appendChild(frame);
  const win = frame.contentWindow;
  if (!win) {
    frame.remove();
    throw new Error("This browser wouldn't open the print dialog.");
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
  await Promise.all(
    [...win.document.images].map(
      (img) =>
        new Promise((resolve) => {
          if (img.complete) resolve(null);
          else img.onload = img.onerror = () => resolve(null);
        }),
    ),
  );
  setTimeout(() => frame.remove(), 60_000);
  win.focus();
  win.print();
}

/** Sends to whichever printer this terminal is set up for. A job key lets the bridge refuse to print
 *  the same job twice if its first reply was lost. Throws PrintDeliveryError when it can tell
 *  whether anything reached the printer. */
export async function deliver(payload: PrintPayload, jobKey: string | null): Promise<DeliveryResult> {
  switch (payload.settings.connection) {
    case "bridge_lan":
    case "bridge_usb":
      return sendViaBridge(payload, jobKey);
    case "webusb":
      await sendViaWebUsb(bytesOf(payload.escpos_base64));
      return {};
    case "bluetooth":
      await sendViaBluetooth(bytesOf(payload.escpos_base64));
      return {};
    case "station":
      // The print station prints it. Printing here as well would make two originals.
      throw new Error("This bill was sent to the counter printer.");
    default:
      await printViaBrowser(payload);
      return {};
  }
}

/** The outcome to record for a delivery that threw. */
export function outcomeOf(err: unknown): "failed" | "uncertain" {
  return err instanceof PrintDeliveryError ? err.outcome : "failed";
}

export function jobKeyOf(jobId: number): string {
  return `job-${jobId}`;
}

interface QueuedReport {
  job_id: number;
  status: PrintJobStatus;
  error: string | null;
}

/** Worth trying again later: unreachable, signed out, or a server fault. Losing a "sent" report would
 *  leave a printed bill looking unprinted, so only a definite refusal is given up on. */
function worthRetrying(err: unknown): boolean {
  return !(err instanceof ApiError) || err.status === 401 || err.status === 408 || err.status === 429 || err.status >= 500;
}

/** The paper outcome still gets recorded if PetroPro was unreachable when it happened. */
export async function reportJob(token: string, report: QueuedReport): Promise<void> {
  try {
    await api.reportPrintJob(token, report.job_id, report.status, report.error);
  } catch (err) {
    if (worthRetrying(err)) writeJson(REPORTS_KEY, [...readJson<QueuedReport[]>(REPORTS_KEY, []), report]);
  }
}

export async function flushPrintReports(token: string): Promise<void> {
  const reports = readJson<QueuedReport[]>(REPORTS_KEY, []);
  if (reports.length === 0) return;
  const left: QueuedReport[] = [];
  for (const report of reports) {
    try {
      await api.reportPrintJob(token, report.job_id, report.status, report.error);
    } catch (err) {
      if (worthRetrying(err)) left.push(report);
    }
  }
  writeJson(REPORTS_KEY, left);
}

/** Keeps a failed receipt on this device, so it can still be printed if PetroPro is unreachable too. */
export function rememberFailed(payload: PrintPayload): void {
  if (!payload.job) return;
  const others = readJson<PrintPayload[]>(FAILED_KEY, []).filter((p) => p.job?.id !== payload.job?.id);
  writeJson(FAILED_KEY, [payload, ...others].slice(0, MAX_FAILED));
}

export function forgetFailed(jobId: number): void {
  writeJson(FAILED_KEY, readJson<PrintPayload[]>(FAILED_KEY, []).filter((p) => p.job?.id !== jobId));
}

export function findFailedForBill(billNo: number): PrintPayload | null {
  return readJson<PrintPayload[]>(FAILED_KEY, []).find((p) => p.job?.bill_no === billNo) ?? null;
}

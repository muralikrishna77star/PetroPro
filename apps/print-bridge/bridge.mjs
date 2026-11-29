#!/usr/bin/env node
// PetroPro print bridge. A browser can't open a raw connection to a printer, and the API runs in the
// cloud where it can't see the station's network, so this small program runs on the billing computer
// and passes receipts on. It has no dependencies. See docs/THERMAL_PRINTING.md for setup, and
// docs/DOT_MATRIX_PRINTING.md for continuous dot-matrix paper, whose position this bridge keeps.
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const VERSION = "1.1.0";
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const CONNECT_TIMEOUT_MS = 5000;
const STATUS_TIMEOUT_MS = 500;
const SENT_MEMORY_MS = 10 * 60 * 1000;
const DLE_EOT_PAPER = Buffer.from([0x10, 0x04, 0x04]);
const PAPER_STATES = ["ready", "none", "unknown"];

/**
 * How a failure left the paper. "not_sent": nothing reached the printer or its Windows queue, so
 * sending again is safe. "uncertain": some or all of it may have, so only someone looking at the
 * printer can say whether to send it again.
 */
function failure(message, outcome, status) {
  return Object.assign(new Error(message), { outcome, ...(status ? { status } : {}) });
}

/** Only private addresses: this is the billing computer's own network, and a stolen pairing token
 *  mustn't turn the bridge into a way of reaching anything else. */
export function isPrivateAddress(address) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return false;
  const [a, b] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 127;
}

function describeNetworkError(err, label) {
  if (err.code === "ECONNREFUSED") return `${label} refused the connection. Is it switched on?`;
  if (err.code === "ETIMEDOUT" || err.code === "EHOSTUNREACH" || err.code === "ENETUNREACH") return `Can't reach ${label}. Check its cable and address.`;
  if (err.code === "ENOTFOUND") return `Can't find ${label}. Check its address.`;
  return `${label} failed: ${err.message}`;
}

/** Sends to a LAN printer, port 9100 style. Most printers answer a paper-sensor query, which catches
 *  an empty roll before the receipt is lost. One that doesn't answer simply gets the receipt. */
export function sendTcp(host, port, data) {
  const label = `Printer ${host}:${port}`;
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let settled = false;
    let written = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(Object.assign(err, { outcome: err.outcome ?? (written ? "uncertain" : "not_sent") }));
      else resolve();
    };
    const connectTimer = setTimeout(() => done(new Error(`Can't reach ${label}. Check its cable and address.`)), CONNECT_TIMEOUT_MS);
    const write = () => {
      if (written || settled) return;
      written = true;
      socket.end(data);
    };
    socket.on("connect", () => {
      clearTimeout(connectTimer);
      socket.write(DLE_EOT_PAPER);
      setTimeout(write, STATUS_TIMEOUT_MS);
    });
    socket.on("data", (reply) => {
      if (!written && reply.length > 0 && (reply[0] & 0x60) === 0x60) done(new Error(`${label} is out of paper`));
    });
    socket.on("error", (err) => {
      clearTimeout(connectTimer);
      done(new Error(describeNetworkError(err, label)));
    });
    socket.on("close", () => {
      clearTimeout(connectTimer);
      if (written) done();
      else done(new Error(`${label} closed the connection before printing`));
    });
  });
}

/** Runs one of the Windows printing scripts. Both mark a failure before anything was handed to
 *  Windows with NOTSENT; anything else, a timeout included, may have reached the print queue. */
function runWindowsScript(script, printer, file) {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(HERE, script), "-Printer", printer, "-File", file],
      { timeout: 30000 },
      (err, _stdout, stderr) => {
        fs.rmSync(file, { force: true });
        if (!err) return resolve();
        const detail = (stderr || err.message).trim();
        // 1801 is Windows' "invalid printer name": usually a printer renamed or reinstalled as a copy.
        if (/error 1801\b/.test(detail)) {
          return listWindowsPrinters().then((names) =>
            reject(
              failure(
                `Windows has no printer called "${printer}". ` +
                  (names.length ? `Its printers are: ${names.join(", ")}. ` : "") +
                  "Choose the right one in Printer Settings and save.",
                "not_sent",
              ),
            ),
          );
        }
        const notSent = err.code === "ENOENT" || /NOTSENT/.test(detail);
        const message = detail.replace(/NOTSENT:\s*/g, "").split(/\r?\n/)[0].slice(0, 200);
        reject(
          failure(
            err.killed ? `Windows didn't finish printing to "${printer}" in time. It may still print.` : `Windows couldn't print to "${printer}": ${message}`,
            notSent ? "not_sent" : "uncertain",
          ),
        );
      },
    );
  });
}

function sendWindows(printer, data) {
  const file = path.join(os.tmpdir(), `petropro-${crypto.randomUUID()}.bin`);
  fs.writeFileSync(file, data);
  return runWindowsScript("windows-raw-print.ps1", printer, file);
}

/** An A4 printer through its own Windows driver: the bill as text in a fixed-width font. A form
 *  feed starts a new sheet, which is how copies are separated. */
function sendWindowsText(printer, text) {
  const file = path.join(os.tmpdir(), `petropro-${crypto.randomUUID()}.txt`);
  fs.writeFileSync(file, text, "utf8");
  return runWindowsScript("windows-text-print.ps1", printer, file);
}

/** Where each printer's paper stands, kept beside the settings so a restart doesn't forget it. */
export function filePaperStore(file) {
  let states = {};
  try {
    states = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // First run, or an unreadable file: every printer starts as "no heading on the paper".
  }
  return {
    get: (key) => (PAPER_STATES.includes(states[key]) ? states[key] : "none"),
    set(key, state) {
      states[key] = state;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(states, null, 2));
    },
  };
}

export function memoryPaperStore() {
  const states = new Map();
  return { get: (key) => states.get(key) ?? "none", set: (key, state) => states.set(key, state) };
}

function listWindowsPrinters() {
  if (process.platform !== "win32") return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-Command", "Get-Printer | Select-Object -ExpandProperty Name"],
      { timeout: 15000 },
      (err, stdout) => resolve(err ? [] : stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)),
    );
  });
}

function json(res, status, body, headers) {
  res.writeHead(status, { ...headers, "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function sameToken(given, expected) {
  const a = crypto.createHash("sha256").update(String(given ?? "")).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("too large"));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/**
 * Three checks stand between a web page and the printer. The Host header stops DNS rebinding, the
 * Origin must be a PetroPro site this bridge was told about, and the token proves this browser was
 * paired by someone at this computer. It listens on loopback only.
 */
export function createBridge({ token, origins, allowedPorts = [9100, 9101, 9102, 9103], senders = {}, paperStore = memoryPaperStore() }) {
  const tcp = senders.tcp ?? sendTcp;
  const windows = senders.windows ?? sendWindows;
  const windowsText = senders.windowsText ?? sendWindowsText;
  const device =
    senders.device ??
    ((p, data) =>
      fs.promises.writeFile(p, data).catch((err) => {
        throw failure(`Couldn't print to ${p}: ${err.message}`, ["ENOENT", "EACCES", "EBUSY", "ENXIO"].includes(err.code) ? "not_sent" : "uncertain");
      }));
  const lookup = senders.lookup ?? (async (host) => (net.isIP(host) ? host : (await dns.lookup(host, { family: 4 })).address));
  const printers = senders.listPrinters ?? listWindowsPrinters;
  const sent = new Map();
  let queue = Promise.resolve();

  function rememberSent(key) {
    const now = Date.now();
    for (const [k, at] of sent) if (now - at > SENT_MEMORY_MS) sent.delete(k);
    sent.set(key, now);
  }

  /** Checks a target and says which physical printer it is, so every browser on this computer that
   *  prints to it shares one paper position. Throws before anything is sent. */
  async function resolve(target) {
    if (target?.type === "lan") {
      const port = Number(target.port);
      if (!allowedPorts.includes(port)) throw failure(`Port ${port} isn't allowed. The bridge allows ${allowedPorts.join(", ")}.`, "not_sent", 400);
      let address;
      try {
        address = await lookup(String(target.host ?? ""));
      } catch (err) {
        throw failure(describeNetworkError(err, `Printer ${target.host}`), "not_sent");
      }
      if (!isPrivateAddress(address)) throw failure("The printer's address must be on the local network", "not_sent", 400);
      return { key: `lan:${address}:${port}`, send: (data) => tcp(address, port, data) };
    }
    if ((target?.type === "usb" || target?.type === "windows_text") && typeof target.printer === "string" && target.printer) {
      const key = `usb:${target.printer.toLowerCase()}`;
      if (target.type === "windows_text") {
        if (process.platform !== "win32" && !senders.windowsText) throw failure("A4 printing through the printer's driver needs Windows", "not_sent", 400);
        return { key, send: (_data, text) => windowsText(target.printer, text) };
      }
      if (/^\/dev\/(usb\/)?lp\d+$/.test(target.printer)) return { key, send: (data) => device(target.printer, data) };
      if (process.platform === "win32" || senders.windows) return { key, send: (data) => windows(target.printer, data) };
      throw failure("On this computer, use a device path such as /dev/usb/lp0", "not_sent", 400);
    }
    throw failure("No printer was named", "not_sent", 400);
  }

  /** One job at a time, so two receipts can't interleave on the paper, and so each job sees the
   *  paper as the job before it left it. */
  function inQueue(task) {
    const attempt = queue.then(task);
    queue = attempt.catch(() => undefined);
    return attempt;
  }

  /**
   * Sends one job, keeping track of the paper. With `paper.lead_base64` (continuous paper), the
   * outlet heading goes first only if the paper has none, and the job leaves the next heading on the
   * paper. `paper.after` "none" is for a job that uses up a loaded heading without leaving one.
   * A failure before sending leaves the paper as it was; an uncertain one leaves it unknown.
   */
  async function printJob({ target, data, text, paper }) {
    const printer = await resolve(target);
    const lead = typeof paper?.lead_base64 === "string" && paper.lead_base64 ? Buffer.from(paper.lead_base64, "base64") : null;
    // After an uncertain job nobody knows if a heading is on the paper. Guessing either way could
    // print a second heading or a bill without one, so the cashier looks and says.
    if (lead && paperStore.get(printer.key) === "unknown") {
      throw Object.assign(
        failure("Check the paper in the printer first: the last job may not have finished. Then choose \"Heading is on the paper\" or \"Reset paper\".", "not_sent", 409),
        { code: "paper_unknown" },
      );
    }
    const wantsHeading = lead !== null && paperStore.get(printer.key) !== "ready";
    try {
      await printer.send(wantsHeading ? Buffer.concat([lead, data]) : data, text);
    } catch (err) {
      if (err.outcome !== "not_sent" && (lead || paper?.after)) paperStore.set(printer.key, "unknown");
      throw err;
    }
    if (lead || paper?.after === "ready") paperStore.set(printer.key, "ready");
    else if (paper?.after === "none") paperStore.set(printer.key, "none");
    return { lead_heading: wantsHeading, paper: paperStore.get(printer.key) };
  }

  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const cors = origins.includes(origin)
      ? {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Headers": "Content-Type, X-Bridge-Token",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          // Chrome asks this before a public site may call a local address.
          "Access-Control-Allow-Private-Network": "true",
          Vary: "Origin",
        }
      : { Vary: "Origin" };

    const hostname = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (hostname !== "127.0.0.1" && hostname !== "localhost") return json(res, 403, { error: "Wrong host" }, {});
    if (origin !== undefined && !origins.includes(origin)) return json(res, 403, { error: `This bridge doesn't accept ${origin}` }, cors);
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      return res.end();
    }

    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true, version: VERSION }, cors);
    if (!sameToken(req.headers["x-bridge-token"], token)) return json(res, 401, { error: "The pairing token is wrong" }, cors);

    if (req.method === "GET" && url.pathname === "/printers") return json(res, 200, { printers: await printers() }, cors);

    if (req.method === "POST" && (url.pathname === "/print" || url.pathname === "/paper")) {
      let body;
      try {
        body = JSON.parse((await readBody(req)).toString("utf8"));
      } catch (err) {
        return json(res, err.message === "too large" ? 413 : 400, { error: "That request couldn't be read" }, cors);
      }
      if (url.pathname === "/paper") return paperRequest(res, body, cors);

      const data = Buffer.from(String(body.data_base64 ?? ""), "base64");
      const text = typeof body.text === "string" ? body.text : "";
      if (data.length === 0 && !(body.target?.type === "windows_text" && text)) return json(res, 400, { error: "There's nothing to print" }, cors);
      const key = typeof body.job_key === "string" ? body.job_key : null;
      // The reply can be lost after the paper came out. Sending it again must not print it twice.
      if (key && sent.has(key)) return json(res, 200, { ok: true, already_sent: true }, cors);

      try {
        const result = await inQueue(() => printJob({ target: body.target, data, text, paper: body.paper }));
        if (key) rememberSent(key);
        return json(res, 200, { ok: true, ...result }, cors);
      } catch (err) {
        return json(res, err.status ?? 502, { error: err.message, outcome: err.outcome ?? "uncertain", ...(err.code === "paper_unknown" ? { code: err.code } : {}) }, cors);
      }
    }
    return json(res, 404, { error: "Not found" }, cors);
  });

  /**
   * The paper in a continuous-paper printer. "status" reads it; "prepare" prints the outlet heading
   * on fresh paper; "ruler" prints the calibration ruler, which leaves no heading; "mark_ready" is
   * the cashier confirming a heading is on the paper; "reset" says there's none, after new paper or
   * a jam, so the next bill prints its own. All but "status" wait behind any job printing now.
   */
  async function paperRequest(res, body, cors) {
    const action = body.action;
    try {
      if (action === "status") {
        const printer = await resolve(body.target);
        return json(res, 200, { paper: paperStore.get(printer.key) }, cors);
      }
      if (action === "reset" || action === "mark_ready") {
        const printer = await resolve(body.target);
        await inQueue(() => paperStore.set(printer.key, action === "reset" ? "none" : "ready"));
        return json(res, 200, { paper: paperStore.get(printer.key) }, cors);
      }
      if (action === "prepare" || action === "ruler") {
        const data = Buffer.from(String(body.data_base64 ?? ""), "base64");
        if (data.length === 0) return json(res, 400, { error: "There's nothing to print" }, cors);
        const result = await inQueue(() => printJob({ target: body.target, data, paper: { after: action === "prepare" ? "ready" : "none" } }));
        return json(res, 200, { ok: true, paper: result.paper }, cors);
      }
      return json(res, 400, { error: "Unknown paper action" }, cors);
    } catch (err) {
      return json(res, err.status ?? 502, { error: err.message, outcome: err.outcome ?? "uncertain" }, cors);
    }
  }
}

function configPath() {
  const base = process.env.PETROPRO_BRIDGE_HOME ?? path.join(process.env.APPDATA ?? path.join(os.homedir(), ".config"), "PetroProBridge");
  return path.join(base, "config.json");
}

/** The token is created on this computer on first run, and kept only here and in the paired browser. */
function loadConfig() {
  const file = configPath();
  if (fs.existsSync(file)) return { file, config: JSON.parse(fs.readFileSync(file, "utf8")) };
  const config = {
    port: 9147,
    token: crypto.randomBytes(24).toString("base64url"),
    origins: ["https://petropro.online", "https://www.petropro.online", "https://petropro-demo.vercel.app", "http://localhost:3000"],
    allowedPorts: [9100, 9101, 9102, 9103],
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 });
  return { file, config };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { file, config } = loadConfig();
  const paperStore = filePaperStore(path.join(path.dirname(file), "paper.json"));
  createBridge({ ...config, paperStore }).listen(config.port, "127.0.0.1", () => {
    console.log(`PetroPro print bridge ${VERSION} is running at http://127.0.0.1:${config.port}`);
    console.log(`Settings: ${file}`);
    console.log(`Accepting: ${config.origins.join(", ")}`);
    console.log(`Pairing token, for Printer Settings in PetroPro: ${config.token}`);
  });
}

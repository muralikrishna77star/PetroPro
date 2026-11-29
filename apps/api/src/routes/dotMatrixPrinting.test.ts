import test from "node:test";
import assert from "node:assert/strict";
import type { PaperBytes, PrintJob, PrintPayload, TerminalPrinterSettings } from "@petropro/shared-types";

process.env.DB_PATH = ":memory:";
const { db } = await import("../db/client.js");
const { buildApp } = await import("../app.js");
const { createSession } = await import("../services/sessions.js");
const { renderCopies } = await import("../services/escpos.js");
const { DEFAULT_TERMINAL_SETTINGS, printSettingsRepo } = await import("../repositories/printing.js");

/**
 * Dot-matrix continuous paper, direct printing and the truthful print outcomes. The physical
 * questions (does the bill tear at the bar, is the heading left in the printer) need a real printer;
 * these check the bytes and the bookkeeping that make that possible. docs/DOT_MATRIX_PRINTING.md.
 */

db.exec(`
  INSERT INTO users (user_id, name, password_hash, role) VALUES ('boss', 'Boss', 'x', 'super_admin'), ('kp', 'R KUMAR', 'x', 'operator');
  INSERT INTO items (code, name) VALUES ('A01', 'DIESEL'), ('B01', 'PETROL'), ('L01', 'ENGINE OIL 1L');
  INSERT INTO vehicles (vehicle_no) VALUES ('TN01AB1234');
  UPDATE tenants SET name = 'Sample Fuels', address_line1 = '12 Main Road', address_line2 = 'Chennai', gst_no = '33AAAAA0000A1Z5', tagline = 'Dealers of Fuel' WHERE id = 1;
`);

const app = await buildApp();
app.log.level = "silent";
test.after(() => app.close());

const token = (user_id: string, role: string) =>
  app.signAccessToken({ user_id, role: role as never, name: user_id }, createSession(user_id, "password", undefined).sessionId);
const admin = token("boss", "super_admin");
const cashier = token("kp", "operator");
const DOT = "dotmatrix-aaaa-1111";
const TABLET = "tablet-bbbb-2222";

const call = (method: "GET" | "PUT" | "POST" | "PATCH", url: string, payload?: unknown, bearer: string = cashier) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${bearer}` }, payload: payload as never });

let keys = 0;
const print = (billNo: number, terminal_id = DOT) => call("POST", `/bills/${billNo}/print-jobs`, { request_key: `dm-key-${++keys}-abcdefgh`, terminal_id });
const setTerminal = (id: string, settings: Partial<TerminalPrinterSettings>) => call("PUT", `/print/terminals/${id}`, settings, admin);

function makeBill(lineCount = 1): number {
  const items = ["A01", "B01", "L01"];
  const lines = Array.from({ length: lineCount }, (_, i) => ({ item: items[i % 3], amount: 100 + i }));
  const total = lines.reduce((s, l) => s + l.amount, 0);
  const bill = db
    .prepare("INSERT INTO bills (bill_date, vehicle_no, user_id, sub_total, tax_total, grand_total, payment_type) VALUES ('2026-06-13 10:00:00', 'TN01AB1234', 'kp', ?, 0, ?, 'cash')")
    .run(total, total);
  const billNo = Number(bill.lastInsertRowid);
  for (const l of lines) {
    db.prepare("INSERT INTO bill_lines (bill_no, item_code, qty, rate, rate_pretax, amount, tax_percent, tax_amount) VALUES (?, ?, 1, ?, ?, ?, 0, 0)").run(billNo, l.item, l.amount, l.amount, l.amount);
  }
  return billNo;
}

const snapshot = () =>
  JSON.stringify([
    db.prepare("SELECT count(*) n, sum(grand_total) t FROM bills").get(),
    db.prepare("SELECT count(*) n FROM bill_lines").get(),
    db.prepare("SELECT * FROM stock_daybook").all(),
    db.prepare("SELECT code, due_amount FROM customers").all(),
    db.prepare("SELECT * FROM bill_number_counters").all(),
  ]);

const bytes = (base64: string) => Buffer.from(base64, "base64");
const CRLF = "\r\n";
const latin = (b: Buffer) => b.toString("latin1");
/** The text a dot-matrix printer puts on paper: ESC/P commands removed. */
const printed = (b: Buffer) => latin(b).replace(/\x1b[@OEF]/g, "").replace(/\x1bW[\x00\x01]/g, "");
const continuous = (extra: Partial<TerminalPrinterSettings> = {}) =>
  setTerminal(DOT, { printer_type: "dot_matrix", connection: "bridge_usb", windows_printer: "EPSON LX-310", continuous_paper: true, chars_per_line: 40, ...extra });

test("a terminal saved before this release keeps printing exactly as it did", async () => {
  const fresh = (await call("GET", "/print/terminals/never-saved-0000")).json() as TerminalPrinterSettings;
  assert.equal(fresh.printer_type, "thermal");
  assert.equal(fresh.continuous_paper, false);
  assert.equal(fresh.gap_lines, 2);
  assert.equal(fresh.feed_lines, 0);
  assert.equal(fresh.direct_print, false);

  // An old row has none of the new keys.
  db.prepare("INSERT INTO print_terminals (terminal_id, settings) VALUES ('old-terminal-0001', ?)").run(JSON.stringify({ connection: "bridge_usb", windows_printer: "POS80", auto_print: true }));
  const billNo = makeBill();
  const payload = (await print(billNo, "old-terminal-0001")).json() as PrintPayload;
  const settings = printSettingsRepo.getTerminal("old-terminal-0001");
  assert.equal(payload.paper, null);
  assert.equal(payload.escpos_base64, renderCopies(payload.document, settings, null, 1).toString("base64"));
  assert.ok(bytes(payload.escpos_base64).includes(Buffer.from([0x1d, 0x56, 0x42, 0x00])), "thermal still cuts");
});

test("settings explain what each connection can and can't do", async () => {
  const refused = async (settings: Partial<TerminalPrinterSettings>, pattern: RegExp) => {
    const res = await setTerminal("check-terminal-01", settings);
    assert.equal(res.statusCode, 400, JSON.stringify(settings));
    assert.match(res.json().error, pattern);
  };
  await refused({ printer_type: "dot_matrix", connection: "browser", continuous_paper: true }, /needs the print bridge/);
  await refused({ printer_type: "dot_matrix", connection: "webusb", continuous_paper: true }, /needs the print bridge/);
  await refused({ printer_type: "dot_matrix", connection: "station", continuous_paper: true }, /counter computer/);
  await refused({ connection: "browser", direct_print: true }, /can't print without showing its dialog/);
  await refused({ printer_type: "a4", connection: "bridge_lan", host: "192.168.1.9" }, /Windows driver/);

  const ok = (await setTerminal("check-terminal-01", { printer_type: "dot_matrix", connection: "bridge_lan", host: "192.168.1.9", continuous_paper: true, gap_lines: 0, feed_lines: 7, show_logo: true, show_qr: true, chars_per_line: 80 })).json() as TerminalPrinterSettings;
  assert.equal(ok.continuous_paper, true);
  assert.equal(ok.gap_lines, 0, "no gap is allowed");
  assert.equal(ok.feed_lines, 7);
  assert.equal(ok.chars_per_line, 80, "a dot-matrix line can be wider than thermal");
  assert.equal(ok.show_logo, false, "no pictures on a dot-matrix printer");
  assert.equal(ok.show_qr, false);

  const bad = (await setTerminal("check-terminal-01", { gap_lines: -1, feed_lines: 2.5 })).json() as TerminalPrinterSettings;
  assert.equal(bad.gap_lines, 0, "a negative gap keeps the saved one");
  assert.equal(bad.feed_lines, 7, "a fraction keeps the saved one");

  // Back to thermal: the hidden tick is dropped rather than refused, and the width fits thermal.
  const thermal = (await setTerminal("check-terminal-01", { printer_type: "thermal" })).json() as TerminalPrinterSettings;
  assert.equal(thermal.continuous_paper, false);
  assert.equal(thermal.chars_per_line, 64);

  const direct = (await setTerminal("check-terminal-01", { connection: "bridge_usb", windows_printer: "POS80", direct_print: true })).json() as TerminalPrinterSettings;
  assert.equal(direct.direct_print, true);
});

for (const gap of [0, 2, 12]) {
  test(`continuous paper, gap ${gap}: bill, gap, next heading, feed, and no form feed`, async () => {
    await continuous({ gap_lines: gap, feed_lines: 3 });
    const billNo = makeBill(2);
    const payload = (await print(billNo)).json() as PrintPayload;
    const data = bytes(payload.escpos_base64);
    assert.ok(payload.paper, "the bridge is given the heading");
    const heading = printed(bytes(payload.paper.heading_base64));
    assert.match(heading, /Sample Fuels/);
    assert.match(heading, /12 Main Road/);
    assert.match(heading, /GSTIN: 33AAAAA0000A1Z5/);
    assert.doesNotMatch(heading, /Bill No|TOTAL|DT :/, "only static outlet details go ahead of time");

    const text = printed(data);
    assert.ok(!data.includes(0x0c), "never a form feed");
    assert.equal(text.match(/Sample Fuels/g)?.length, 1, "one heading per bill: the next bill's");
    const at = text.indexOf(heading.split(CRLF)[0]);
    const [body, next] = [text.slice(0, at), text.slice(at)];
    assert.match(body, new RegExp(`^-+${CRLF}CASH SALES`), "the bill starts under the heading already on the paper");
    assert.match(body, /TOTAL Rs\.201\.00/);
    assert.ok(body.endsWith(`THANK YOU VISIT AGAIN${CRLF}${CRLF.repeat(gap)}`), `exactly ${gap} blank lines before the next heading`);
    assert.equal(next, heading + CRLF.repeat(3), "the heading, then the calibrated feed");
    assert.ok(latin(data).startsWith("\x1b@\x1bO"), "initialise, and never skip over a perforation");
  });
}

test("on a roll of torn-off bills, each bill of any length carries exactly one heading", async () => {
  await continuous({ gap_lines: 2, feed_lines: 1 });
  const paper: Buffer[] = [];
  let lead: Buffer | null = null;
  for (const lines of [1, 3, 7]) {
    const payload = (await print(makeBill(lines))).json() as PrintPayload;
    // What the bridge does: the heading goes first only while the paper has none.
    if (!lead) paper.push((lead = bytes(payload.paper!.heading_base64)));
    paper.push(bytes(payload.escpos_base64));
  }
  const roll = printed(Buffer.concat(paper));
  // Tear in each gap: between a bill's last line and the next heading.
  const torn = roll.split(`THANK YOU VISIT AGAIN${CRLF}`).slice(0, -1);
  assert.equal(torn.length, 3);
  for (const bill of torn) {
    assert.equal(bill.match(/Sample Fuels/g)?.length, 1, bill);
    assert.equal(bill.match(/Bill No\./g)?.length, 1);
  }
  assert.match(roll.split(`THANK YOU VISIT AGAIN${CRLF}`).at(-1)!, /Sample Fuels/, "the next heading stays on the paper in the printer");
});

test("copies and reprints each carry their own heading, and use the one already loaded", async () => {
  await continuous({ copies: 2 });
  const billNo = makeBill();
  const first = (await print(billNo)).json() as PrintPayload;
  assert.equal(printed(bytes(first.escpos_base64)).match(/Sample Fuels/g)?.length, 2);
  await call("PATCH", `/print-jobs/${first.job!.id}`, { status: "sent" });
  const reprint = (await print(billNo)).json() as PrintPayload;
  assert.equal(reprint.job!.kind, "duplicate");
  assert.ok(reprint.paper, "a reprint uses the loaded heading and leaves the next one");
  const text = printed(bytes(reprint.escpos_base64));
  assert.equal(text.match(/Sample Fuels/g)?.length, 1, "one copy");
  assert.match(text, /DUPLICATE BILL/);
  await continuous({ copies: 1 });
});

test("plain-text protocol sends no control codes at all", async () => {
  await continuous({ dot_matrix_protocol: "text" });
  const payload = (await print(makeBill())).json() as PrintPayload;
  const data = bytes(payload.escpos_base64);
  assert.ok(![...data].some((b) => b < 0x20 && b !== 0x0d && b !== 0x0a), "only printable characters, CR and LF");
  assert.ok(![...bytes(payload.paper!.heading_base64)].some((b) => b < 0x20 && b !== 0x0d && b !== 0x0a));
  await continuous({ dot_matrix_protocol: "escp" });
});

test("dot-matrix without continuous paper prints the whole bill and its feed", async () => {
  await setTerminal(DOT, { continuous_paper: false, feed_lines: 4 });
  const payload = (await print(makeBill())).json() as PrintPayload;
  assert.equal(payload.paper, null);
  const text = printed(bytes(payload.escpos_base64));
  assert.match(text, /^ *Sample Fuels/);
  assert.ok(text.endsWith(`THANK YOU VISIT AGAIN${CRLF}${CRLF.repeat(4)}`));
});

test("preparing paper hands out heading bytes and changes nothing", async () => {
  await continuous({ feed_lines: 2 });
  const before = snapshot();
  const jobs = (db.prepare("SELECT count(*) n FROM print_jobs").get() as { n: number }).n;
  const res = await call("POST", "/print/paper", { terminal_id: DOT });
  assert.equal(res.statusCode, 200, res.body);
  const paper = res.json() as PaperBytes;
  assert.equal(snapshot(), before, "no bill, no bill number, no stock or account change");
  assert.equal((db.prepare("SELECT count(*) n FROM print_jobs").get() as { n: number }).n, jobs, "not a print job");

  const heading = printed(bytes(paper.heading_base64));
  assert.equal(printed(bytes(paper.prepare_base64)), heading + CRLF.repeat(2));
  assert.equal(paper.heading_lines, heading.split(CRLF).length - 1);
  const ruler = printed(bytes(paper.ruler_base64));
  assert.match(ruler, /NOT A BILL/);
  assert.ok(ruler.trimEnd().endsWith("01"), "the line at the print head is 01");

  // Cashiers can prepare the saved printer, not try out unsaved settings.
  assert.equal((await call("POST", "/print/paper", { settings: { printer_type: "dot_matrix", connection: "bridge_usb", continuous_paper: true } })).statusCode, 403);
  assert.equal((await call("POST", "/print/paper", { settings: { printer_type: "dot_matrix", connection: "bridge_usb", continuous_paper: true } }, admin)).statusCode, 200);
  assert.equal((await call("POST", "/print/paper", { terminal_id: "never-saved-0000" })).statusCode, 409, "not a continuous printer");
});

test("an uncertain print is never sent again until someone checks the printer", async () => {
  await continuous();
  const billNo = makeBill();
  const before = snapshot();
  const job = ((await print(billNo)).json() as PrintPayload).job!;
  const reported = (await call("PATCH", `/print-jobs/${job.id}`, { status: "uncertain", error: "No answer from the printer" })).json() as PrintJob;
  assert.equal(reported.status, "uncertain");
  assert.equal(reported.error, "No answer from the printer");

  const again = await print(billNo);
  assert.equal(again.statusCode, 409, "a fresh click doesn't print it again");
  assert.match(again.json().error, /may already have printed/);
  const retry = await call("POST", `/print-jobs/${job.id}/retry`, { terminal_id: DOT });
  assert.equal(retry.statusCode, 409);

  const confirmed = await call("POST", `/print-jobs/${job.id}/retry`, { terminal_id: DOT, confirm_not_printed: true });
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  assert.equal((confirmed.json() as PrintPayload).job!.id, job.id, "the same job, still the original");
  assert.equal((confirmed.json() as PrintPayload).job!.kind, "original");
  assert.equal((db.prepare("SELECT count(*) n FROM audit_logs WHERE action = 'retry_uncertain_print' AND entity_id = ?").get(String(billNo)) as { n: number }).n, 1);
  assert.equal(snapshot(), before, "no sale is repeated");
});

test("'It printed' settles an uncertain job, so the next print is a duplicate", async () => {
  await continuous();
  const billNo = makeBill();
  const job = ((await print(billNo)).json() as PrintPayload).job!;
  await call("PATCH", `/print-jobs/${job.id}`, { status: "uncertain" });
  assert.equal(((await call("PATCH", `/print-jobs/${job.id}`, { status: "sent" })).json() as PrintJob).status, "sent");
  assert.equal(((await print(billNo)).json() as PrintPayload).job!.kind, "duplicate");
});

test("a cancelled print dialog can be marked not printed, and prints again as the original", async () => {
  await setTerminal(TABLET, { connection: "browser", printer_type: "thermal" });
  const billNo = makeBill();
  const job = ((await call("POST", `/bills/${billNo}/print-jobs`, { request_key: "dialog-key-abcdefgh", terminal_id: TABLET })).json() as PrintPayload).job!;
  await call("PATCH", `/print-jobs/${job.id}`, { status: "sent" });
  const marked = await call("PATCH", `/print-jobs/${job.id}`, { status: "failed", not_printed: true });
  assert.equal(marked.statusCode, 200, marked.body);
  assert.equal((marked.json() as PrintJob).status, "failed");
  assert.equal((db.prepare("SELECT count(*) n FROM audit_logs WHERE action = 'print_not_printed' AND entity_id = ?").get(String(billNo)) as { n: number }).n, 1);
  const retried = (await call("POST", `/print-jobs/${job.id}/retry`, { terminal_id: TABLET })).json() as PrintPayload;
  assert.equal(retried.job!.kind, "original", "no DUPLICATE banner on a bill that never printed");

  // A silent printer's "sent" can't be undone: that bill came out, so another copy is a duplicate.
  await continuous();
  const other = makeBill();
  const silent = ((await print(other)).json() as PrintPayload).job!;
  await call("PATCH", `/print-jobs/${silent.id}`, { status: "sent" });
  assert.equal((await call("PATCH", `/print-jobs/${silent.id}`, { status: "failed", not_printed: true })).statusCode, 409);
});

test("a tablet's bill printed at a dot-matrix counter uses the counter's continuous paper", async () => {
  await continuous({ terminal_name: "Counter 1", print_station: true });
  await setTerminal(TABLET, { connection: "station", station_id: DOT });
  await call("POST", `/print/stations/${DOT}/work`); // the station is listening
  const billNo = makeBill();
  const queued = (await call("POST", `/bills/${billNo}/print-jobs`, { request_key: "tablet-key-abcdefgh", terminal_id: TABLET })).json() as PrintPayload;
  assert.equal(queued.job!.status, "queued");
  const work = (await call("POST", `/print/stations/${DOT}/work`)).json() as { kind: string; payload: PrintPayload };
  assert.equal(work.kind, "job");
  assert.ok(work.payload.paper, "the station's bridge is given the heading");
  assert.equal(printed(bytes(work.payload.escpos_base64)).match(/Sample Fuels/g)?.length, 1);
  await setTerminal(DOT, { print_station: false });
});

test("an A4 printer gets text for its Windows driver, a sheet per copy", async () => {
  await setTerminal("a4-terminal-0001", { printer_type: "a4", connection: "bridge_usb", windows_printer: "HP Smart Tank", copies: 2, show_logo: true });
  const payload = (await print(makeBill(), "a4-terminal-0001")).json() as PrintPayload;
  assert.equal(payload.escpos_base64, "", "no raw bytes for a driver-based printer");
  assert.equal(payload.paper, null);
  const sheets = payload.text.split("\f");
  assert.equal(sheets.length, 2);
  assert.match(sheets[0], /Sample Fuels/);
  assert.doesNotMatch(sheets[0], /\[logo\]/, "no picture placeholders on paper");
});

test("a test page on continuous paper uses the loaded heading too", async () => {
  const payload = (await call("POST", "/print/test", { settings: { ...DEFAULT_TERMINAL_SETTINGS, printer_type: "dot_matrix", connection: "bridge_usb", continuous_paper: true } }, admin)).json() as PrintPayload;
  assert.ok(payload.paper);
  const text = printed(bytes(payload.escpos_base64));
  assert.match(text, /^-+\r\n +TEST PRINT - NOT A BILL/);
  assert.match(text, /Continuous paper: gap 2, feed 0/);
});

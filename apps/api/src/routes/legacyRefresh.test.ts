import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A real file, because the backup taken before the refresh needs one.
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "petropro-refresh-"));
process.env.DB_PATH = path.join(testDir, "test.db");
const { db } = await import("../db/client.js");
const { buildApp } = await import("../app.js");
const { hashPassword } = await import("../services/auth.js");
const { listBackups } = await import("../services/backup.js");
const { vehiclesRepo } = await import("../repositories/vehicles.js");

const app = await buildApp();
app.log.level = "silent";
test.after(async () => {
  await app.close();
  db.close();
  fs.rmSync(testDir, { recursive: true, force: true });
});

type Field = [name: string, type: "C" | "N" | "D", length: number, decimals?: number];
type Row = Record<string, string | number | null>;

/** A real FoxPro table, byte by byte (as in legacyImport.test.ts). */
function dbf(fields: Field[], rows: Row[]): Buffer {
  const recordSize = 1 + fields.reduce((sum, f) => sum + f[2], 0);
  const headerSize = 32 + fields.length * 32 + 1;
  const buf = Buffer.alloc(headerSize + rows.length * recordSize + 1, 0x20);
  buf.fill(0, 0, 32);
  buf[0] = 0x03;
  buf.writeUInt32LE(rows.length, 4);
  buf.writeUInt16LE(headerSize, 8);
  buf.writeUInt16LE(recordSize, 10);
  fields.forEach(([name, type, length, decimals], i) => {
    const at = 32 + i * 32;
    buf.fill(0, at, at + 32);
    buf.write(name, at, "latin1");
    buf[at + 11] = type.charCodeAt(0);
    buf[at + 16] = length;
    buf[at + 17] = decimals ?? 0;
  });
  buf[headerSize - 1] = 0x0d;
  rows.forEach((row, r) => {
    let at = headerSize + r * recordSize + 1;
    for (const [name, type, length, decimals] of fields) {
      const value = row[name];
      if (value !== null && value !== undefined) {
        const text =
          type === "N"
            ? (typeof value === "number" ? value.toFixed(decimals ?? 0) : value).padStart(length)
            : type === "D"
              ? String(value).replace(/-/g, "")
              : String(value);
        buf.write(text.slice(0, length), at, "latin1");
      }
      at += length;
    }
  });
  buf[buf.length - 1] = 0x1a;
  return buf;
}

const BILL: Field[] = [
  ["BILL_NO", "N", 10], ["VEH_NO", "C", 13], ["BILL_DATE", "D", 8], ["STATUS", "C", 1], ["ICODE", "C", 3],
  ["QTY", "N", 9, 3], ["RATE", "N", 10, 2], ["AMT", "N", 10, 2], ["USER_ID", "C", 10], ["CUST_CODE", "C", 5],
  ["RETAIL", "N", 1], ["BTIME", "C", 10], ["SER_CHG", "N", 10, 5], ["RATEBTX", "N", 8, 2], ["TAX_PER", "N", 8, 2], ["TAX_AMT", "N", 8, 2],
];
const STOCK: Field[] = [
  ["ICODE", "C", 3], ["SDATE", "D", 8], ["OSTOCK", "N", 10, 2], ["CSTOCK", "N", 10, 2],
  ["RECEIPTS", "N", 10, 2], ["DAMAGED", "N", 10, 2], ["SALES", "N", 10, 2], ["BALANCE", "N", 10, 2],
];
const bill = (no: number, date: string, extra: Row = {}): Row => ({
  BILL_NO: no, VEH_NO: "TN 01 AB 1234", BILL_DATE: date, STATUS: "R", ICODE: "MS", QTY: 10, RATE: 100, AMT: 1000,
  USER_ID: "KP", CUST_CODE: "C01", RETAIL: 1, BTIME: "10:00:00", SER_CHG: 0, RATEBTX: 100, TAX_PER: 0, TAX_AMT: 0, ...extra,
});
const stock = (date: string): Row => ({ ICODE: "MS", SDATE: date, OSTOCK: 100, CSTOCK: 90, RECEIPTS: 0, DAMAGED: 0, SALES: 10, BALANCE: 90 });

/** A Petbill work folder whose business date is 3 May 2026. */
function folder(): Record<string, Buffer> {
  return {
    "GROUP.DBF": dbf([["GROUP_CODE", "C", 5], ["DESC", "C", 20]], [{ GROUP_CODE: "F1", DESC: "Fuel" }]),
    "ITEM.DBF": dbf(
      [["ICODE", "C", 5], ["IDESC", "C", 20], ["GROUP_CODE", "C", 5], ["IPRICEW", "N", 10, 2], ["IPRICER", "N", 10, 2], ["PUR_VAL", "N", 10, 2], ["MAGE", "C", 1], ["TAX_PER", "N", 6, 2]],
      [{ ICODE: "MS", IDESC: "PETROL", GROUP_CODE: "F1", IPRICEW: 101, IPRICER: 102, PUR_VAL: 95, MAGE: "Y", TAX_PER: 0 }],
    ),
    "CUSTOMER.DBF": dbf(
      [["CUST_CODE", "C", 5], ["NAME", "C", 30], ["ADDRESS", "C", 30], ["PRINT", "C", 30], ["DUE_AMT", "N", 12, 2], ["CR_LMT", "N", 12, 2], ["SER_CHG", "N", 8, 2], ["TINNO", "C", 15], ["GSTNO", "C", 15]],
      [{ CUST_CODE: "C01", NAME: "FLEET CO", DUE_AMT: 5000, CR_LMT: 100000, SER_CHG: 0 }],
    ),
    "VEH_DET.DBF": dbf(
      [["VEH_NO", "C", 13], ["CUST_CODE", "C", 5], ["FLEETCARD", "C", 16]],
      [{ VEH_NO: "TN 01 AB 1234", CUST_CODE: "C01" }, { VEH_NO: "TN 01 AB 1234", CUST_CODE: "C01" }],
    ),
    "USERTAB.DBF": dbf(
      [["USER_ID", "C", 10], ["NAME", "C", 15], ["PWD", "C", 50], ["LEVEL", "N", 1]],
      [{ USER_ID: "KP", NAME: "KUMAR", PWD: "482913", LEVEL: 0 }, { USER_ID: "boss", NAME: "BOSS", PWD: "777777", LEVEL: 0 }],
    ),
    "DATESTAT.DBF": dbf([["DATEHLD", "D", 8]], [{ DATEHLD: "2026-05-03" }]),
    "BILLNO.DBF": dbf([["BILLNO", "N", 10], ["TYPE", "C", 1]], [{ BILLNO: 900, TYPE: "C" }, { BILLNO: 300, TYPE: "R" }, { BILLNO: 0, TYPE: "N" }]),
    "APRBIL26.DBF": dbf(BILL, [bill(1, "2026-04-02"), bill(2, "2026-04-15", { QTY: 5, AMT: 500 })]),
    "APRSTK26.DBF": dbf(STOCK, [stock("2026-04-02")]),
    "MAYBIL26.DBF": dbf(BILL, [bill(3, "2026-05-03")]),
    "MAYSTK26.DBF": dbf(STOCK, [stock("2026-05-02"), stock("2026-05-03")]),
    "MAGE26.DBF": dbf(
      [["BILL_NO", "N", 10], ["STATUS", "C", 1], ["VEH_NO", "C", 13], ["ICODE", "C", 3], ["OR", "N", 10], ["CR", "N", 10], ["MILEAGE", "N", 8, 2]],
      [{ BILL_NO: 1, STATUS: "R", VEH_NO: "TN 01 AB 1234", ICODE: "MS", OR: 1000, CR: 1100, MILEAGE: 10 }],
    ),
    "NOTES.TXT": Buffer.from("not a table"),
  };
}

db.exec(`
  INSERT INTO users (user_id, name, password_hash, role) VALUES
    ('boss', 'Boss', '${hashPassword("boss-pass")}', 'super_admin'),
    ('root', 'Root', '${hashPassword("root-pass")}', 'super_admin'),
    ('KP', 'Kp', '${hashPassword("old-pass")}', 'super_admin'),
    ('desk', 'Desk', '${hashPassword("desk-pass")}', 'operator');
  INSERT INTO items (code, name, price_retail) VALUES ('MS', 'Petrol', 100);
  INSERT INTO customers (code, name, phone) VALUES ('C01', 'Fleet Co', '9876543210');
  INSERT INTO vehicles (vehicle_no, customer_code) VALUES ('TN01AB1234', 'C01');
  -- PetroPro's own data: one bill before the refresh date (kept) and one inside it (replaced).
  INSERT INTO bills (bill_no, bill_date, vehicle_no, customer_code, user_id, sub_total, tax_total, grand_total, payment_type)
    VALUES (900, '2026-03-15 09:00:00', 'TN01AB1234', 'C01', 'desk', 300, 0, 300, 'credit'),
           (901, '2026-04-10 09:00:00', 'TN01AB1234', 'C01', 'desk', 700, 0, 700, 'credit');
  INSERT INTO bill_lines (bill_no, item_code, qty, rate, rate_pretax, amount) VALUES (900, 'MS', 3, 100, 100, 300), (901, 'MS', 7, 100, 100, 700);
  INSERT INTO receipts (rec_date, customer_code, amount, mode) VALUES ('2026-04-20', 'C01', 250, 'cash');
`);

async function login(user_id: string, password: string) {
  return app.inject({ method: "POST", url: "/auth/login", payload: { user_id, password } });
}
const boss = (await login("boss", "boss-pass")).json().token as string;
const desk = (await login("desk", "desk-pass")).json().token as string;
const call = (method: "GET" | "POST" | "DELETE", url: string, token = boss, payload?: unknown, raw?: Buffer) =>
  app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}`, ...(raw ? { "content-type": "application/octet-stream" } : {}) },
    payload: (raw ?? payload) as never,
  });

async function upload(session: string, files: Record<string, Buffer>) {
  for (const [name, content] of Object.entries(files)) {
    const res = await call("POST", `/legacy-refresh/${session}/files?filename=${name}`, boss, undefined, content);
    if (name === "NOTES.TXT") assert.equal(res.statusCode, 400);
    else assert.equal(res.statusCode, 200, `${name}: ${res.body}`);
  }
}

async function run(session: string, kind: "preview" | "commit") {
  assert.equal((await call("POST", `/legacy-refresh/${session}/${kind}`, boss, { from: "2026-04-01" })).statusCode, 202);
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 50));
    const job = (await call("GET", `/legacy-refresh/${session}`)).json();
    if (job.state !== "running") return job;
  }
  throw new Error("refresh never finished");
}

const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;

test("only a Super Admin or Owner can refresh", async () => {
  assert.equal((await call("POST", "/legacy-refresh/aaaa1111-0000-4000-8000-000000000000/files?filename=ITEM.DBF", desk, undefined, Buffer.from("x"))).statusCode, 403);
});

test("a Petbill business date in the future is refused", async () => {
  const session = "dddd4444-0000-4000-8000-000000000000";
  const files = folder();
  files["DATESTAT.DBF"] = dbf([["DATEHLD", "D", 8]], [{ DATEHLD: "2099-01-01" }]);
  await upload(session, files);
  const preview = await run(session, "preview");
  assert.equal(preview.state, "failed");
  assert.match(preview.error, /in the future/);
  await call("DELETE", `/legacy-refresh/${session}`);
});

test("a folder missing a month's bills previews, but won't run", async () => {
  const session = "bbbb2222-0000-4000-8000-000000000000";
  const files = folder();
  delete files["MAYBIL26.DBF"];
  await upload(session, files);
  const preview = await run(session, "preview");
  assert.equal(preview.state, "done");
  assert.deepEqual(preview.report.missing_files, ["MAYBIL26.DBF"]);
  const commit = await run(session, "commit");
  assert.equal(commit.state, "failed");
  assert.match(commit.error, /MAYBIL26\.DBF/);
  assert.equal(count("SELECT COUNT(*) AS n FROM bills"), 2, "nothing changed");
  await call("DELETE", `/legacy-refresh/${session}`);
});

test("preview changes nothing; the refresh replaces the period, updates masters and users, and keeps earlier data", async () => {
  const session = "cccc3333-0000-4000-8000-000000000000";
  await upload(session, folder());

  const preview = await run(session, "preview");
  assert.equal(preview.state, "done", preview.error);
  assert.equal(preview.report.committed, false);
  assert.equal(preview.report.to, "2026-05-03");
  assert.equal(preview.report.business_date, "2026-05-03", "billing date comes from DATESTAT.DBF");
  assert.equal(preview.report.removed.bills, 1);
  assert.equal(preview.report.removed.receipts, 1);
  assert.equal(preview.report.after.bills, 3);
  assert.equal(count("SELECT COUNT(*) AS n FROM bills"), 2, "a preview writes nothing");
  assert.equal((await login("KP", "old-pass")).statusCode, 200, "passwords untouched by a preview");

  const done = await run(session, "commit");
  assert.equal(done.state, "done", done.error);
  assert.equal(done.report.committed, true);
  assert.ok(listBackups().some((b) => b.filename === done.report.backup), "backup taken first");

  // The period now holds Petbill's bills; the March bill and its line are untouched.
  assert.equal(count("SELECT COUNT(*) AS n FROM bills WHERE date(bill_date) >= '2026-04-01'"), 3);
  assert.equal(count("SELECT COUNT(*) AS n FROM bills WHERE bill_no = 901"), 0);
  assert.equal(count("SELECT COUNT(*) AS n FROM bill_lines WHERE bill_no = 900"), 1);
  assert.equal(count("SELECT COUNT(*) AS n FROM receipts"), 0);
  // Petbill's "TN 01 AB 1234" is the TN01AB1234 already on file: no second vehicle, bills point at it.
  assert.equal(count("SELECT COUNT(*) AS n FROM vehicles"), 1);
  assert.equal(count("SELECT COUNT(*) AS n FROM bills WHERE vehicle_no = 'TN01AB1234'"), 4);
  assert.equal(vehiclesRepo.resolve("tn01ab1234")?.customer_code, "C01");
  assert.equal(count("SELECT COUNT(*) AS n FROM mileage_log"), 1);
  // Stock up to the day before Petbill's business date is closed; that day stays open for billing.
  assert.equal(count("SELECT COUNT(*) AS n FROM stock_daybook WHERE sdate = '2026-05-02' AND closed = 1"), 1);
  // Petbill's still-open day comes in open: its sales so far show, and PetroPro can carry on billing.
  assert.equal(count("SELECT COUNT(*) AS n FROM stock_daybook WHERE sdate = '2026-05-03' AND closed = 0 AND sales = 10"), 1);
  assert.equal(done.report.open_day_stock, 1);
  // Printed numbers: imported bills keep Petbill's, and the next ones continue Petbill's counters.
  assert.equal(count("SELECT COUNT(*) AS n FROM bills WHERE bill_series = 'R' AND bill_number = 3 AND fin_year = '2026-27'"), 1);
  assert.deepEqual(done.report.next_bill_numbers, { fin_year: "2026-27", cash: 901, credit: 301 });
  assert.equal((db.prepare("SELECT running_date AS d FROM business_date").get() as { d: string }).d, "2026-05-03");

  // Masters: Petbill's figures win; a phone Petbill doesn't have is kept.
  const customer = db.prepare("SELECT name, due_amount, credit_limit, phone FROM customers WHERE code = 'C01'").get() as Record<string, unknown>;
  assert.deepEqual({ ...customer }, { name: "FLEET CO", due_amount: 5000, credit_limit: 100000, phone: "9876543210" });
  assert.equal((db.prepare("SELECT price_retail AS p FROM items WHERE code = 'MS'").get() as { p: number }).p, 102);

  // Users: Petbill password, Operator role; the person running it keeps theirs.
  assert.equal((await login("KP", "old-pass")).statusCode, 401);
  const kp = await login("KP", "482913");
  assert.equal(kp.statusCode, 200);
  assert.equal(kp.json().user.role, "operator");
  assert.equal((await call("GET", "/users/KP/password")).json().password, "482913", "the owner can look up a Petbill password");
  assert.equal((db.prepare("SELECT password_enc AS e FROM users WHERE user_id = 'boss'").get() as { e: string | null }).e, null);
  assert.equal((db.prepare("SELECT role FROM users WHERE user_id = 'boss'").get() as { role: string }).role, "super_admin");
  assert.equal((await login("boss", "777777")).statusCode, 200);
  assert.equal((await call("GET", `/legacy-refresh/${session}`)).json().state, "done");
});

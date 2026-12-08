import test from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("../db/client.js");
const { buildApp } = await import("../app.js");
const { hashPassword } = await import("../services/auth.js");
const { splitGst } = await import("../repositories/taxReports.js");

const app = await buildApp();
app.log.level = "silent";
test.after(() => app.close());

// Figures from Petbill's MARBIL26.DBF: diesel is untaxed, oil 18%, a 5% item, all tax-inclusive.
db.exec(`
  INSERT INTO users (user_id, name, password_hash, role) VALUES
    ('boss', 'Boss', '${hashPassword("boss-pass")}', 'super_admin'),
    ('tab1', 'Tablet', '${hashPassword("tab-pass")}', 'operator');
  UPDATE users SET billing_only = 1 WHERE user_id = 'tab1';
  INSERT INTO groups (code, name) VALUES ('A', 'FUEL'), ('D', 'OILS');
  INSERT INTO items (code, name, group_code, tax_percent) VALUES
    ('A01', 'DIESEL', 'A', 0), ('D20', 'ENGINE OIL', 'D', 18), ('E09', 'DISTILLED WATER', 'D', 5);
  INSERT INTO bills (bill_no, bill_date, grand_total, payment_type, status, bill_number, bill_series) VALUES
    (1, '2026-03-02 09:00:00', 4444.36, 'cash', 'active', 101, 'C'),
    (2, '2026-03-02 10:00:00', 865.00, 'credit', 'active', 55, 'R'),
    (3, '2026-03-02 11:00:00', 280.00, 'cash', 'cancelled', 102, 'C'),
    (4, '2026-03-03 09:00:00', 1250.00, 'cash', 'active', 103, 'C');
  INSERT INTO bill_lines (bill_no, item_code, qty, rate, rate_pretax, amount, tax_percent, tax_amount) VALUES
    (1, 'A01', 44.64, 99.56, 99.56, 4444.36, 0, 0),
    (2, 'D20', 3, 280, 237.29, 840, 18, 128.13),
    (2, 'E09', 1, 25, 23.81, 25, 5, 1.19),
    (3, 'D20', 1, 280, 237.29, 280, 18, 42.71),
    (4, 'D20', 1, 1250, 1059.32, 1250, 18, 190.68);
`);

const login = await app.inject({ method: "POST", url: "/auth/login", payload: { user_id: "boss", password: "boss-pass" } });
const token = login.json().token as string;
const get = (url: string, bearer = token) => app.inject({ method: "GET", url, headers: { authorization: `Bearer ${bearer}` } });

test("GST split halves the tax, with SGST taking the odd paisa", () => {
  assert.deepEqual(splitGst(128.13), { cgst: 64.07, sgst: 64.06 });
  assert.deepEqual(splitGst(190.68), { cgst: 95.34, sgst: 95.34 });
  assert.deepEqual(splitGst(0), { cgst: 0, sgst: 0 });
});

test("day tax report lists taxed lines only, skipping cancelled bills", async () => {
  const res = await get("/reports/tax/bills?from=2026-03-02&to=2026-03-02");
  assert.equal(res.statusCode, 200, res.body);
  const rows = res.json();
  assert.deepEqual(rows.map((r: { item_code: string }) => r.item_code), ["D20", "E09"]);
  assert.equal(rows[0].bill_number, 55);
  assert.equal(rows[0].bill_series, "R");
  assert.equal(rows[0].taxable_value, 711.87);
  assert.equal(rows[0].cgst + rows[0].sgst, 128.13);
  assert.equal(rows[0].total, 840);
});

test("a rate filter picks one rate; 0 picks the untaxed fuel; all takes everything", async () => {
  const at18 = (await get("/reports/tax/bills?from=2026-03-01&to=2026-03-31&rate=18")).json();
  assert.deepEqual(at18.map((r: { tax_amount: number }) => r.tax_amount), [128.13, 190.68]);
  const untaxed = (await get("/reports/tax/bills?from=2026-03-01&to=2026-03-31&rate=0")).json();
  assert.deepEqual(untaxed.map((r: { item_code: string }) => r.item_code), ["A01"]);
  const all = (await get("/reports/tax/items?from=2026-03-02&to=2026-03-02&rate=all")).json();
  assert.deepEqual(all.map((r: { item_code: string }) => r.item_code), ["A01", "D20", "E09"]);
  assert.equal(all[0].group_name, "FUEL");
});

test("day-wise and month-wise summaries total each period", async () => {
  const days = (await get("/reports/tax/daily?from=2026-03-01&to=2026-03-31")).json();
  assert.deepEqual(
    days.map((d: { bucket: string; tax_amount: number; total: number; bill_count: number }) => [d.bucket, d.tax_amount, d.total, d.bill_count]),
    [["2026-03-02", 129.32, 865, 1], ["2026-03-03", 190.68, 1250, 1]],
  );
  const months = (await get("/reports/tax/monthly?from=2025-04-01&to=2026-03-31")).json();
  assert.equal(months.length, 1);
  assert.equal(months[0].bucket, "2026-03");
  assert.equal(months[0].tax_amount, 320);
  assert.equal(months[0].cgst + months[0].sgst, 320);
});

test("GST summary carries CGST and SGST", async () => {
  const rows = (await get("/reports/gst?from=2026-03-02&to=2026-03-02&granularity=day")).json();
  const at18 = rows.find((r: { tax_percent: number }) => r.tax_percent === 18);
  assert.deepEqual([at18.cgst, at18.sgst, at18.tax_amount, at18.taxable_value], [64.07, 64.06, 128.13, 711.87]);
});

test("each tax report downloads as Excel", async () => {
  for (const kind of ["bills", "items", "daily", "monthly"]) {
    const res = await get(`/reports/tax/${kind}.xlsx?from=2026-03-01&to=2026-03-31`);
    assert.equal(res.statusCode, 200, `${kind}: ${res.body}`);
    assert.match(String(res.headers["content-type"]), /spreadsheetml/);
    assert.equal(res.rawPayload.subarray(0, 2).toString(), "PK");
  }
  assert.equal((await get("/reports/gst.xlsx?from=2026-03-01&to=2026-03-31&granularity=month")).statusCode, 200);
});

test("bad dates, rates and report names are refused", async () => {
  for (const query of ["", "from=2026-03-05&to=2026-03-01", "from=2026-02-30&to=2026-03-01", "from=2026-03-01&to=2026-03-02&rate=abc"]) {
    assert.equal((await get(`/reports/tax/bills?${query}`)).statusCode, 400, query);
  }
  assert.equal((await get("/reports/tax/nope?from=2026-03-01&to=2026-03-02")).statusCode, 404);
});

test("a Billing-screen-only account can't run tax reports", async () => {
  const tab = (await app.inject({ method: "POST", url: "/auth/login", payload: { user_id: "tab1", password: "tab-pass" } })).json().token;
  assert.equal((await get("/reports/tax/bills?from=2026-03-01&to=2026-03-02", tab)).statusCode, 403);
});

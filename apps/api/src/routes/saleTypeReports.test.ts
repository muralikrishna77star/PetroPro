import test from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("../db/client.js");
const { buildApp } = await import("../app.js");
const { hashPassword } = await import("../services/auth.js");
const { seriesFor } = await import("../repositories/billNumbers.js");

const app = await buildApp();
app.log.level = "silent";
test.after(() => app.close());

// Card and UPI bills share the Cash series (C) with cash bills; credit bills have their own (R).
db.exec(`
  INSERT INTO users (user_id, name, password_hash, role) VALUES ('boss', 'Boss', '${hashPassword("boss-pass")}', 'super_admin');
  INSERT INTO groups (code, name) VALUES ('A', 'FUEL'), ('D', 'OILS');
  INSERT INTO items (code, name, group_code, tax_percent) VALUES ('A01', 'DIESEL', 'A', 0), ('D20', 'ENGINE OIL', 'D', 18);
  INSERT INTO customers (code, name) VALUES ('C01', 'Transport Co');
  INSERT INTO vehicles (vehicle_no, customer_code) VALUES ('TN01AA1111', NULL), ('TN01AA2222', NULL), ('TN01AA3333', NULL), ('TN01AA4444', 'C01');
  INSERT INTO bills (bill_no, bill_date, grand_total, payment_type, status, bill_number, bill_series, user_id, vehicle_no, customer_code) VALUES
    (1, '2026-03-02 09:00:00', 1000, 'cash', 'active', 101, 'C', 'boss', 'TN01AA1111', NULL),
    (2, '2026-03-02 10:00:00', 2000, 'card', 'active', 102, 'C', 'boss', 'TN01AA2222', 'C01'),
    (3, '2026-03-02 11:00:00', 500, 'upi', 'active', 103, 'C', 'boss', 'TN01AA3333', NULL),
    (4, '2026-03-02 12:00:00', 4000, 'credit', 'active', 55, 'R', 'boss', 'TN01AA4444', 'C01'),
    (5, '2026-03-02 13:00:00', 280, 'card', 'cancelled', 104, 'C', 'boss', 'TN01AA2222', NULL),
    (6, '2026-03-03 09:00:00', 1180, 'card', 'active', 105, 'C', 'boss', 'TN01AA2222', NULL);
  INSERT INTO bill_lines (bill_no, item_code, qty, rate, rate_pretax, amount, tax_percent, tax_amount) VALUES
    (1, 'A01', 10, 100, 100, 1000, 0, 0),
    (2, 'A01', 20, 100, 100, 2000, 0, 0),
    (3, 'A01', 5, 100, 100, 500, 0, 0),
    (4, 'A01', 40, 100, 100, 4000, 0, 0),
    (5, 'D20', 1, 280, 237.29, 280, 18, 42.71),
    (6, 'D20', 1, 1180, 1000, 1180, 18, 180);
`);

const login = await app.inject({ method: "POST", url: "/auth/login", payload: { user_id: "boss", password: "boss-pass" } });
const token = login.json().token as string;
const get = (url: string) => app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
const range = "from=2026-03-01&to=2026-03-31";

test("card and UPI bills take Cash series numbers", () => {
  assert.equal(seriesFor("by_type", "card"), "C");
  assert.equal(seriesFor("by_type", "upi"), "C");
  assert.equal(seriesFor("by_type", "credit"), "R");
});

test("Bill Register: sale_type=card lists only card bills; without it, every bill", async () => {
  const card = (await get(`/reports/bills?${range}&sale_type=card`)).json() as { bill_no: number; bill_series: string }[];
  assert.deepEqual(card.map((b) => b.bill_no), [2, 5, 6]);
  assert.ok(card.every((b) => b.bill_series === "C"));
  const active = (await get(`/reports/bills?${range}&sale_type=card&status=active`)).json() as { bill_no: number }[];
  assert.deepEqual(active.map((b) => b.bill_no), [2, 6]);
  assert.equal((await get(`/reports/bills?${range}`)).json().length, 6);
  assert.equal((await get(`/reports/bills?${range}&sale_type=all`)).json().length, 6);
});

test("Sales reports filter by sale type", async () => {
  const items = (await get(`/reports/sales?groupBy=item&granularity=month&${range}&sale_type=card`)).json() as {
    item_code: string;
    amount: number;
  }[];
  assert.deepEqual(
    items.map((r) => [r.item_code, r.amount]),
    [["A01", 2000], ["D20", 1180]],
  );
  const cashiers = (await get(`/reports/sales?groupBy=cashier&granularity=month&${range}&sale_type=upi`)).json();
  assert.equal(cashiers[0].amount, 500);
  const all = (await get(`/reports/sales?groupBy=item&granularity=month&${range}`)).json() as { amount: number }[];
  assert.equal(all.reduce((s, r) => s + r.amount, 0), 8680);
  const vehicles = (await get(`/reports/vehicles?${range}&sale_type=card`)).json() as { vehicle_no: string; amount: number }[];
  assert.deepEqual(vehicles, [{ vehicle_no: "TN01AA2222", bill_count: 2, amount: 3180 }]);
});

test("Tax and GST reports filter by sale type, Excel included", async () => {
  const lines = (await get(`/reports/tax/bills?${range}&rate=all&sale_type=card`)).json() as { bill_no: number }[];
  assert.deepEqual(lines.map((r) => r.bill_no), [2, 6]);
  const daily = (await get(`/reports/tax/daily?${range}&rate=all&sale_type=cash`)).json() as { total: number }[];
  assert.deepEqual(daily.map((r) => r.total), [1000]);
  const gst = (await get(`/reports/gst?${range}&granularity=month&sale_type=card`)).json() as { total: number }[];
  assert.equal(gst.reduce((s, r) => s + r.total, 0), 3180);
  for (const url of [`/reports/tax/items.xlsx?${range}&sale_type=card`, `/reports/gst.xlsx?${range}&sale_type=card`]) {
    const res = await get(url);
    assert.equal(res.statusCode, 200, res.body);
    assert.match(String(res.headers["content-type"]), /spreadsheetml/);
  }
});

test("an unknown sale type is refused, not read as every bill", async () => {
  for (const url of [
    `/reports/bills?${range}&sale_type=fleet_card`,
    `/reports/sales?groupBy=item&${range}&sale_type=cheque`,
    `/reports/tax/bills?${range}&sale_type=CARD`,
    `/reports/gst.xlsx?${range}&sale_type=x`,
  ]) {
    assert.equal((await get(url)).statusCode, 400, url);
  }
});

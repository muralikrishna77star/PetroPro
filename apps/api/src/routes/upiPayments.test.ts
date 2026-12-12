import test from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("../db/client.js");
const { buildApp } = await import("../app.js");
const { hashPassword } = await import("../services/auth.js");

const app = await buildApp();
app.log.level = "silent";
test.after(() => app.close());

db.exec(`
  INSERT INTO users (user_id, name, password_hash, role) VALUES
    ('boss', 'Owner', '${hashPassword("boss-pass")}', 'owner'),
    ('desk', 'Cashier', '${hashPassword("desk-pass")}', 'operator'),
    ('pump', 'Attendant', '${hashPassword("pump-pass")}', 'field_operator');
  INSERT INTO items (code, name, price_retail, tax_percent) VALUES ('MS', 'Petrol', 102.63, 0), ('OIL', 'Oil', 118, 18), ('FREE', 'No rate', 0, 0);
`);
const tokenFor = async (user_id: string) =>
  (await app.inject({ method: "POST", url: "/auth/login", payload: { user_id, password: `${user_id}-pass` } })).json().token as string;
const [boss, desk, pump] = [await tokenFor("boss"), await tokenFor("desk"), await tokenFor("pump")];
const call = (method: "GET" | "POST" | "PUT", url: string, token: string, payload?: unknown) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload: payload as never });
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test("the UPI ID is checked, kept by a client that doesn't send it, and can be removed", async () => {
  const profile = { name: "Station", payment_qr_code: null };
  for (const bad of ["station", "a@b c", "pay@", "x@ok&am=1"]) {
    assert.equal((await call("PUT", "/tenant", boss, { ...profile, upi_id: bad })).statusCode, 400, bad);
  }
  assert.equal((await call("PUT", "/tenant", boss, { ...profile, upi_id: " station.pay-1@okhdfcbank " })).json().upi_id, "station.pay-1@okhdfcbank");
  assert.equal((await call("PUT", "/tenant", boss, profile)).json().upi_id, "station.pay-1@okhdfcbank");
  assert.equal((await call("PUT", "/tenant", desk, { ...profile, upi_id: "mine@okbank" })).statusCode, 403, "a cashier can't redirect payments");
  assert.equal((await call("PUT", "/tenant", boss, { ...profile, upi_id: "" })).json().upi_id, null);
});

test("a UPI fill from the pump reaches the cashier marked UPI and is billed at exactly the QR code's amount", async () => {
  for (const amount of [500, 99.99, 1237.45]) {
    const sent = await call("POST", "/pending-transactions", pump, { vehicle_no: "TN01AB1234", item_code: "MS", amount, payment_type: "upi" });
    assert.equal(sent.statusCode, 201, sent.body);
    const waiting = (await call("GET", "/pending-transactions", desk)).json() as { id: number; payment_type: string; amount: number }[];
    assert.deepEqual(waiting.map((w) => [w.payment_type, w.amount]), [["upi", amount]]);

    const settled = await call("POST", "/bills/settle", desk, { pendingId: waiting[0].id, paymentType: "upi", extraLines: [{ item_code: "OIL", qty: 1 }] });
    assert.equal(settled.statusCode, 201, settled.body);
    const { bill, lines } = settled.json();
    near(lines[0].amount, amount);
    near(bill.grand_total, amount + 118);
    assert.equal(bill.payment_type, "upi");
    assert.equal(lines[0].qty, Math.round((amount / 102.63) * 1000) / 1000);
  }
});

test("a UPI entry must carry an amount, and nothing but UPI can be marked", async () => {
  const entry = { vehicle_no: "TN01AB1234", item_code: "MS" };
  assert.equal((await call("POST", "/pending-transactions", pump, { ...entry, qty: 5, payment_type: "upi" })).statusCode, 400);
  assert.equal((await call("POST", "/pending-transactions", pump, { ...entry, amount: -5, payment_type: "upi" })).statusCode, 400);
  assert.equal((await call("POST", "/pending-transactions", pump, { ...entry, amount: 5, payment_type: "credit" })).statusCode, 400);
  const plain = await call("POST", "/pending-transactions", pump, { ...entry, qty: 5 });
  assert.equal(plain.json().payment_type, null);
  const settled = (await call("POST", "/bills/settle", desk, { pendingId: plain.json().id, paymentType: "cash" })).json();
  assert.equal(settled.lines[0].qty, 5);
  near(settled.bill.grand_total, 513.15);
});

test("a bill line sold by rupees comes to exactly that, tax included; by quantity nothing changes", async () => {
  const bill = async (line: object) => call("POST", "/bills", pump, { paymentType: "upi", vehicleNo: "TN01AB1234", lines: [line] });
  const byRupees = (await bill({ item_code: "OIL", qty: 999, amount: 200 })).json();
  near(byRupees.bill.grand_total, 200);
  near(byRupees.bill.tax_total, 30.51);
  assert.equal(byRupees.lines[0].qty, 1.695, "the quantity comes from the amount, not from what was sent");
  near((await bill({ item_code: "MS", qty: 2 })).json().bill.grand_total, 205.26);
  for (const line of [{ item_code: "MS", qty: 1, amount: 0 }, { item_code: "MS", qty: 1, amount: -5 }, { item_code: "FREE", qty: 1, amount: 50 }, { item_code: "MS", qty: 1, amount: 0.01 }]) {
    assert.equal((await bill(line)).statusCode, 400, JSON.stringify(line));
  }
});

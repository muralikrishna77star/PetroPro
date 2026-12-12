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
    ('boss', 'Owner', '${hashPassword("boss-pass")}', 'owner'), ('desk', 'Cashier', '${hashPassword("desk-pass")}', 'operator');
  INSERT INTO items (code, name, price_retail) VALUES ('MS', 'Petrol', 100), ('DSL', 'Diesel', 90);
`);
const tokenFor = async (user_id: string) =>
  (await app.inject({ method: "POST", url: "/auth/login", payload: { user_id, password: `${user_id}-pass` } })).json().token as string;
const [boss, desk] = [await tokenFor("boss"), await tokenFor("desk")];
const call = (method: "POST" | "PUT", url: string, token: string, payload: unknown) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload: payload as never });
const bill = (line: object, clientRef?: string) => call("POST", "/bills", desk, { paymentType: "cash", clientRef, lines: [{ item_code: "MS", qty: 5, ...line }] });
const setPrice = (price_retail: number, name = "Petrol") =>
  call("PUT", "/items/MS", boss, { name, price_wholesale: 0, price_retail, purchase_value: 0, track_mileage: false, tax_percent: 0 });
const pastPrices = () => (db.prepare("SELECT price_retail AS p FROM item_past_prices ORDER BY id").all() as { p: number }[]).map((r) => r.p);

test("a bill made offline keeps its rate after a price change, and the owner can see it in the audit log", async () => {
  assert.equal((await setPrice(104)).statusCode, 200);
  const old = await bill({ rate: 100 }, "offline-1");
  assert.equal(old.statusCode, 201, old.body);
  assert.equal(old.json().bill.grand_total, 500);
  assert.equal(old.json().lines[0].rate, 100);
  const audit = db.prepare("SELECT details FROM audit_logs WHERE action = 'offline_bill_at_old_rate'").all() as { details: string }[];
  assert.equal(audit.length, 1);
  assert.deepEqual(JSON.parse(audit[0].details), { lines: [{ item_code: "MS", rate: 100, current_rate: 104 }] });

  assert.equal((await bill({ rate: 100 }, "offline-1")).json().bill.bill_no, old.json().bill.bill_no, "sent twice, billed once");
  const byRupees = (await bill({ rate: 100, amount: 250 })).json();
  assert.equal(byRupees.bill.grand_total, 250);
  assert.equal(byRupees.lines[0].qty, 2.5);
});

test("without a rate, or at the current one, a bill uses the current rate and isn't flagged", async () => {
  const before = (db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'offline_bill_at_old_rate'").get() as { n: number }).n;
  assert.equal((await bill({})).json().bill.grand_total, 520);
  assert.equal((await bill({ rate: 104 })).json().bill.grand_total, 520);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'offline_bill_at_old_rate'").get() as { n: number }).n, before);
});

test("a made-up rate, another item's, or one replaced over a week ago is refused and bills nothing", async () => {
  const count = () => (db.prepare("SELECT COUNT(*) AS n FROM bills").get() as { n: number }).n;
  const before = count();
  for (const rate of [1, 90, 99.99, 0, -100, "100"]) assert.equal((await bill({ rate })).statusCode, 400, String(rate));
  db.exec("UPDATE item_past_prices SET replaced_at = datetime('now', '-8 days')");
  const stale = await bill({ rate: 100 });
  assert.equal(stale.statusCode, 400);
  assert.match(stale.json().error, /last 7 days \(now ₹104\)/);
  assert.equal(count(), before);
});

test("only a real price change is noted", async () => {
  const before = pastPrices().length;
  await setPrice(104, "Petrol renamed");
  assert.equal(pastPrices().length, before);
  await setPrice(105);
  assert.deepEqual(pastPrices().slice(before), [104]);
});

test("a bill whose total isn't what the screen showed is refused until the cashier has seen the new one", async () => {
  await setPrice(110);
  const send = (expectedTotal?: number, clientRef?: string, line: object = {}) =>
    call("POST", "/bills", desk, { paymentType: "cash", clientRef, expectedTotal, lines: [{ item_code: "MS", qty: 5, ...line }] });
  const stock = () => JSON.stringify(db.prepare("SELECT * FROM stock_daybook WHERE item_code = 'MS'").all());
  const before = stock();
  const refused = await send(525, "till-1");
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json().error, /now comes to ₹550\.00, not ₹525\.00/);
  assert.equal(stock(), before, "nothing posted");

  const saved = await send(550, "till-1");
  assert.equal(saved.statusCode, 201, saved.body);
  await setPrice(111);
  assert.equal((await send(550, "till-1")).json().bill.bill_no, saved.json().bill.bill_no, "a lost reply still finds the saved bill");
  assert.equal((await send(undefined)).statusCode, 201, "a screen from before this update still bills");
  assert.equal((await send(500, undefined, { amount: 500 })).statusCode, 201, "rupees stay rupees at any rate");
  assert.equal((await send(554.99)).statusCode, 201, "a paisa of rounding is allowed");
});

test("settling a fill from the pump checks the shown total too", async () => {
  const pending = async () => {
    db.exec("INSERT INTO pending_transactions (vehicle_no, item_code, qty, attendant_id) VALUES ('TN01AB1234', 'MS', 10, 'desk')");
    return (db.prepare("SELECT max(id) AS id FROM pending_transactions").get() as { id: number }).id;
  };
  const id = await pending();
  const settle = (expectedTotal: number) =>
    call("POST", "/bills/settle", desk, { pendingId: id, paymentType: "cash", extraLines: [{ item_code: "DSL", qty: 1 }], expectedTotal });
  assert.equal((await settle(1190)).statusCode, 400);
  assert.equal((db.prepare("SELECT status FROM pending_transactions WHERE id = ?").get(id) as { status: string }).status, "pending");
  assert.equal((await settle(1200)).statusCode, 201);
});

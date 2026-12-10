import test from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("../db/client.js");
const { buildApp } = await import("../app.js");
const { hashPassword } = await import("../services/auth.js");
const { customersRepo } = await import("../repositories/customers.js");
const { itemsRepo } = await import("../repositories/items.js");
const { businessDateRepo } = await import("../repositories/businessDate.js");
const { recordReceipt } = await import("../services/customerAccounts.js");
const { getCustomerLedger } = await import("../services/ledger.js");

const app = await buildApp();
app.log.level = "silent";
test.after(() => app.close());

db.exec(`
  INSERT INTO users (user_id, name, password_hash, role) VALUES
    ('boss', 'Owner', '${hashPassword("boss-pass")}', 'owner'),
    ('pump', 'Pump Boy', '${hashPassword("pump-pass")}', 'field_operator');
`);
const blank = { joined_on: null, address: null, print_name: null, phone: null, service_charge: 0, tin_no: null, gst_no: null, email: null };
customersRepo.create({ code: "FL1", name: "Fleet One", credit_limit: 5000, customer_type: "fleet", repay_days: 7, ...blank });
customersRepo.create({ code: "CR1", name: "Credit One", credit_limit: 0, ...blank });
itemsRepo.create({ code: "DSL", name: "DIESEL", price_wholesale: 100, price_retail: 100, purchase_value: 90, tax_percent: 0 });

async function login(user_id: string, password: string) {
  const res = await app.inject({ method: "POST", url: "/auth/login", payload: { user_id, password } });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().token as string;
}
const owner = await login("boss", "boss-pass");
const pumpBoy = await login("pump", "pump-pass");
const call = (method: "GET" | "POST" | "PUT", url: string, payload?: unknown, token = owner) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload: payload as never });
const sell = (paymentType: string, customerCode: string | undefined, qty: number, token = owner) =>
  call("POST", "/bills", { paymentType, customerCode, vehicleNo: "TN01AB1234", lines: [{ item_code: "DSL", qty }] }, token);
const setFleetEntry = (value: "YES" | "NO") => db.prepare("UPDATE settings SET value = ? WHERE key = 'FLEETCARDENTRY'").run(value);

test("Fleet Card sales are refused while Fleet-card entry is off in Settings", async () => {
  setFleetEntry("NO");
  const res = await sell("fleet_card", "FL1", 1);
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /switched off/);
  setFleetEntry("YES");
});

test("a Fleet Card bill is a cash-series bill that raises what the fleet customer owes and shows in their ledger", async () => {
  const res = await sell("fleet_card", "FL1", 10);
  assert.equal(res.statusCode, 201, res.body);
  const bill = res.json().bill;
  assert.equal(bill.payment_type, "fleet_card");
  assert.equal(bill.customer_code, "FL1");
  assert.equal(bill.bill_series, "C");
  assert.equal(customersRepo.get("FL1")?.due_amount, 1000);
  const ledger = getCustomerLedger("FL1");
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].description, `Fleet Card bill #${bill.bill_number ?? bill.bill_no}`);
  assert.equal(ledger[0].debit, 1000);

  // Cancelling takes it back off.
  assert.equal((await call("POST", `/bills/${bill.bill_no}/cancel`, {})).statusCode, 200);
  assert.equal(customersRepo.get("FL1")?.due_amount, 0);
});

test("credit and fleet customers never mix", async () => {
  const fleetOnCredit = await sell("credit", "FL1", 1);
  assert.equal(fleetOnCredit.statusCode, 400);
  assert.match(fleetOnCredit.json().error, /Fleet Card customer/);
  const creditOnFleet = await sell("fleet_card", "CR1", 1);
  assert.equal(creditOnFleet.statusCode, 400);
  assert.match(creditOnFleet.json().error, /not a Fleet Card customer/);
  // No customer typed: the vehicle's owner is used, and a vehicle nobody owns has none.
  const noOwner = await call("POST", "/bills", { paymentType: "fleet_card", vehicleNo: "KA05ZZ9999", lines: [{ item_code: "DSL", qty: 1 }] });
  assert.equal(noOwner.statusCode, 400);
  assert.match(noOwner.json().error, /need a fleet customer/);
  assert.equal((await sell("credit", "CR1", 1)).statusCode, 201);
});

test("the fleet limit is enforced", async () => {
  // Owes nothing now; 5000 limit.
  assert.equal((await sell("fleet_card", "FL1", 40)).statusCode, 201);
  const over = await sell("fleet_card", "FL1", 11);
  assert.equal(over.statusCode, 400);
  assert.match(over.json().error, /limit exceeded/);
  const status = (await call("GET", "/customers/FL1/fleet-status?amount=1100")).json();
  assert.equal(status.due_amount, 4000);
  assert.equal(status.limit, 5000);
  assert.match(status.blocked, /limit exceeded/);
});

test("an unpaid Fleet Card bill older than the repay days stops new Fleet Card sales until a receipt pays it", async () => {
  const today = businessDateRepo.get();
  const tenDaysAgo = new Date(Date.parse(`${today}T00:00:00Z`) - 10 * 86_400_000).toISOString().slice(0, 10);
  db.prepare("UPDATE bills SET bill_date = ? WHERE customer_code = 'FL1' AND status != 'cancelled'").run(`${tenDaysAgo} 10:00:00`);

  const late = await sell("fleet_card", "FL1", 1);
  assert.equal(late.statusCode, 400);
  assert.match(late.json().error, /unpaid for 10 days/);
  const status = (await call("GET", "/customers/FL1/fleet-status")).json();
  assert.equal(status.oldest_unpaid_days, 10);
  assert.equal(status.oldest_unpaid.unpaid, 4000);

  // A part payment still leaves that bill unpaid.
  recordReceipt({ customer_code: "FL1", amount: 1000, mode: "cash", cashier_id: "boss" });
  assert.equal((await sell("fleet_card", "FL1", 1)).statusCode, 400);
  recordReceipt({ customer_code: "FL1", amount: 3000, mode: "cash", cashier_id: "boss" });
  assert.equal(customersRepo.get("FL1")?.due_amount, 0);
  assert.equal((await sell("fleet_card", "FL1", 1)).statusCode, 201);
});

test("a pump-side field operator can't make Fleet Card sales", async () => {
  assert.equal((await sell("fleet_card", "FL1", 1, pumpBoy)).statusCode, 403);
});

test("the customer master keeps type and repay days when an edit leaves them out", async () => {
  const { customer_type, repay_days, due_amount, report_style, ...rest } = customersRepo.get("FL1")!;
  void customer_type; void repay_days; void due_amount; void report_style;
  const res = await call("PUT", "/customers/FL1", { ...rest, name: "Fleet One Ltd" });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().customer_type, "fleet");
  assert.equal(res.json().repay_days, 7);
  const changed = await call("PUT", "/customers/FL1", { ...rest, customer_type: "fleet", repay_days: 14 });
  assert.equal(changed.json().repay_days, 14);
});

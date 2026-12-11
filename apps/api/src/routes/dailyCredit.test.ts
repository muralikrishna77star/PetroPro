import test from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("../db/client.js");
const { buildApp } = await import("../app.js");
const { hashPassword } = await import("../services/auth.js");
const { itemsRepo } = await import("../repositories/items.js");
const { customersRepo } = await import("../repositories/customers.js");

const app = await buildApp();
app.log.level = "silent";
test.after(() => app.close());

db.exec(`
  INSERT INTO users (user_id, name, password_hash, role) VALUES
    ('boss', 'Boss', '${hashPassword("boss-pass")}', 'super_admin'),
    ('desk', 'Counter', '${hashPassword("desk-pass")}', 'operator'),
    ('pump', 'Pump Boy', '${hashPassword("pump-pass")}', 'field_operator');
`);
// Rs 100 a litre, untaxed, so a bill's total is easy to pick: 6.4 L = Rs 640.
itemsRepo.create({ code: "DSL", name: "DIESEL", price_wholesale: 100, price_retail: 100, purchase_value: 90, tax_percent: 0 });
customersRepo.create({ code: "D01", name: "Tea Stall", credit_limit: 3000, customer_category: "daily" } as never);
customersRepo.create({ code: "D02", name: "Auto Stand", credit_limit: 0, customer_category: "daily" } as never);
customersRepo.create({ code: "C01", name: "Transport Co", credit_limit: 0 } as never);

async function login(user_id: string, password: string) {
  const res = await app.inject({ method: "POST", url: "/auth/login", payload: { user_id, password } });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().token as string;
}
const desk = await login("desk", "desk-pass");
const call = (method: "GET" | "POST" | "PUT", url: string, payload?: unknown, token = desk) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload: payload as never });

const sell = (paymentType: string, customerCode: string | undefined, litres: number, token = desk) =>
  call("POST", "/bills", { paymentType, customerCode, lines: [{ item_code: "DSL", qty: litres }] }, token);
const due = (code: string) => customersRepo.get(code)?.due_amount;

let first: number;
let second: number;

test("a Daily Credit bill takes a Cash number and goes on the Daily Creditor's dues", async () => {
  const a = await sell("daily_credit", "D01", 6.4);
  assert.equal(a.statusCode, 201, a.body);
  const b = await sell("daily_credit", "D01", 7.5);
  assert.equal(b.statusCode, 201, b.body);
  first = a.json().bill.bill_no;
  second = b.json().bill.bill_no;
  assert.equal(a.json().bill.bill_series, "C");
  assert.equal(a.json().bill.payment_type, "daily_credit");
  assert.equal(b.json().bill.bill_number, a.json().bill.bill_number + 1, "next number in the Cash series");
  assert.equal(due("D01"), 1390);

  const cash = await sell("cash", undefined, 1);
  assert.equal(cash.json().bill.bill_number, b.json().bill.bill_number + 1, "cash bills share the series");
});

test("Daily Creditors and credit customers never mix, and the limit holds", async () => {
  assert.match((await sell("credit", "D01", 1)).json().error, /Daily Creditor/);
  assert.match((await sell("daily_credit", "C01", 1)).json().error, /isn't a Daily Creditor/);
  assert.match((await sell("daily_credit", undefined, 1)).json().error, /customer code/);
  const over = await sell("daily_credit", "D01", 17); // 1390 + 1700 > 3000
  assert.equal(over.statusCode, 400);
  assert.match(over.json().error, /limit/);
  assert.equal(due("D01"), 1390, "a refused sale posts nothing");
  assert.equal((await sell("cheque", undefined, 1)).statusCode, 400, "unknown payment types are refused");
  const pump = await login("pump", "pump-pass");
  assert.equal((await sell("daily_credit", "D01", 1, pump)).statusCode, 403);
});

test("Billing sees the position before the sale", async () => {
  const status = (await call("GET", "/customers/D01/daily-credit?amount=2000")).json();
  assert.equal(status.is_daily_creditor, true);
  assert.equal(status.due_amount, 1390);
  assert.equal(status.open_bills, 2);
  assert.equal(status.oldest_open.balance, 640);
  assert.match(status.blocked, /limit/);
  assert.equal((await call("GET", "/customers/D01/daily-credit?amount=100")).json().blocked, null);
});

test("a round figure settles the oldest bill first and part of the next, leaving the rest due", async () => {
  const plan = (await call("GET", "/daily-credit/D01/plan?amount=1000")).json();
  assert.deepEqual(
    plan.allocations.map((a: { bill_no: number; amount: number; balance_after: number }) => [a.bill_no, a.amount, a.balance_after]),
    [[first, 640, 0], [second, 360, 390]],
  );
  assert.equal(plan.due_after, 390);
  assert.equal(due("D01"), 1390, "a plan saves nothing");

  const paid = await call("POST", "/daily-credit/D01/payments", { amount: 1000, mode: "cash" });
  assert.equal(paid.statusCode, 201, paid.body);
  assert.equal(due("D01"), 390);

  const account = (await call("GET", "/daily-credit/D01")).json();
  assert.deepEqual(
    account.open_bills.map((b: { bill_no: number; total: number; settled: number; balance: number }) => [b.bill_no, b.total, b.settled, b.balance]),
    [[second, 750, 360, 390]],
  );
  assert.equal(account.payments[0].amount, 1000);
  assert.equal(account.payments[0].allocations.length, 2);
});

test("the cashier can pick the bill a payment goes to first", async () => {
  const c = (await sell("daily_credit", "D01", 2)).json().bill.bill_no; // Rs 200, newer than `second`
  const paid = await call("POST", "/daily-credit/D01/payments", { amount: 250, mode: "upi", bill_nos: [c] });
  assert.equal(paid.statusCode, 201, paid.body);
  const settled = paid.json().settlement.allocations.map((a: { bill_no: number; amount: number }) => [a.bill_no, a.amount]);
  assert.deepEqual(settled, [[c, 200], [second, 50]], "the picked bill first, the rest to the oldest");
  assert.equal(due("D01"), 340);
});

test("paying more than is owed, or against someone else's bill, is refused", async () => {
  const over = await call("POST", "/daily-credit/D01/payments", { amount: 500, mode: "cash" });
  assert.equal(over.statusCode, 400);
  assert.match(over.json().error, /more than/);
  const other = await call("POST", "/daily-credit/D02/payments", { amount: 10, mode: "cash", bill_nos: [second] });
  assert.equal(other.statusCode, 400);
  assert.equal(due("D01"), 340);
  assert.equal((await call("POST", "/daily-credit/C01/payments", { amount: 10 })).statusCode, 400, "not for credit customers");
});

test("an ordinary receipt for a Daily Creditor settles the oldest bills too", async () => {
  const res = await call("POST", "/receipts", { customer_code: "D01", amount: 40, mode: "cash" });
  assert.equal(res.statusCode, 201, res.body);
  const open = (await call("GET", "/daily-credit/D01")).json().open_bills;
  assert.deepEqual(open.map((b: { balance: number }) => b.balance), [300]);
});

test("a bill paid against can't be cancelled; an unpaid one can, and its due goes", async () => {
  const boss = await login("boss", "boss-pass");
  const blocked = await call("POST", `/bills/${second}/cancel`, {}, boss);
  assert.equal(blocked.statusCode, 400);
  assert.match(blocked.json().error, /already been paid/);

  const fresh = (await sell("daily_credit", "D02", 3)).json().bill.bill_no;
  assert.equal(due("D02"), 300);
  const cancelled = await call("POST", `/bills/${fresh}/cancel`, {}, boss);
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.equal(due("D02"), 0);
});

test("the Daily Credit list, ledger and reports see Daily Credit bills", async () => {
  const list = (await call("GET", "/daily-credit")).json() as { code: string; outstanding: number; open_bills: number }[];
  assert.deepEqual(list.map((c) => [c.code, c.outstanding, c.open_bills]), [["D01", 300, 1], ["D02", 0, 0]]);

  const boss = await login("boss", "boss-pass");
  const today = (await call("GET", "/business-date", undefined, boss)).json().date as string;
  const range = `from=${today}&to=${today}`;
  const register = (await call("GET", `/reports/bills?${range}&sale_type=daily_credit&status=active`, undefined, boss)).json();
  assert.equal(register.length, 3);
  assert.ok(register.every((b: { bill_series: string }) => b.bill_series === "C"));
  const ledger = (await call("GET", `/reports/customers/D01/ledger?${range}`, undefined, boss)).json();
  assert.match(JSON.stringify(ledger), /Daily Credit bill/);
});

test("a Cash bill moves to Daily Credit and back, keeping its number", async () => {
  customersRepo.create({ code: "D03", name: "Flower Shop", credit_limit: 1000, customer_category: "daily" } as never);
  const { shiftsRepo } = await import("../repositories/shifts.js");
  const cashBefore = shiftsRepo.cashSalesSince("desk", "2000-01-01 00:00:00");
  const sold = (await sell("cash", undefined, 4)).json().bill; // Rs 400 cash
  const move = (billNo: number, body: object, token = desk) => call("POST", `/bills/${billNo}/sale-type`, body, token);

  assert.match((await move(sold.bill_no, { to: "daily_credit", customerCode: "C01" })).json().error, /isn't a Daily Creditor/);
  assert.match((await move(sold.bill_no, { to: "daily_credit" })).json().error, /Choose the Daily Creditor/);
  assert.equal((await move(sold.bill_no, { to: "upi" })).statusCode, 400);

  const moved = await move(sold.bill_no, { to: "daily_credit", customerCode: "d03" });
  assert.equal(moved.statusCode, 200, moved.body);
  assert.equal(moved.json().payment_type, "daily_credit");
  assert.equal(moved.json().customer_code, "D03");
  assert.equal(moved.json().bill_number, sold.bill_number, "same Cash number");
  assert.equal(moved.json().bill_series, "C");
  assert.equal(due("D03"), 400);
  assert.equal(shiftsRepo.cashSalesSince("desk", "2000-01-01 00:00:00"), cashBefore, "no longer cash in the drawer");
  assert.match((await move(sold.bill_no, { to: "daily_credit", customerCode: "D03" })).json().error, /Only a Cash bill/);

  const back = await move(sold.bill_no, { to: "cash" });
  assert.equal(back.statusCode, 200, back.body);
  assert.equal(back.json().payment_type, "cash");
  assert.equal(due("D03"), 0);
  assert.equal(shiftsRepo.cashSalesSince("desk", "2000-01-01 00:00:00"), cashBefore + 400);

  const audit = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'move_bill_sale_type'").get() as { n: number };
  assert.equal(audit.n, 2);
});

test("moving is refused over the limit, once paid against, and for other days unless owner", async () => {
  const move = (billNo: number, body: object, token = desk) => call("POST", `/bills/${billNo}/sale-type`, body, token);
  const big = (await sell("cash", undefined, 11)).json().bill; // Rs 1100 > D03's Rs 1000 limit
  assert.match((await move(big.bill_no, { to: "daily_credit", customerCode: "D03" })).json().error, /limit/);
  const card = (await sell("card", undefined, 1)).json().bill;
  assert.match((await move(card.bill_no, { to: "daily_credit", customerCode: "D03" })).json().error, /Only a Cash bill/);

  const small = (await sell("cash", undefined, 3)).json().bill;
  assert.equal((await move(small.bill_no, { to: "daily_credit", customerCode: "D03" })).statusCode, 200);
  assert.equal((await call("POST", "/daily-credit/D03/payments", { amount: 100, mode: "cash" })).statusCode, 201);
  assert.match((await move(small.bill_no, { to: "cash" })).json().error, /already been paid/);

  const old = (await sell("cash", undefined, 2)).json().bill;
  db.prepare("UPDATE bills SET bill_date = '2020-01-15 10:00:00' WHERE bill_no = ?").run(old.bill_no);
  const refused = await move(old.bill_no, { to: "daily_credit", customerCode: "D03" });
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json().error, /earlier day/);
  const boss = await login("boss", "boss-pass");
  assert.equal((await move(old.bill_no, { to: "daily_credit", customerCode: "D03" }, boss)).statusCode, 200);

  const pump = await login("pump", "pump-pass");
  assert.equal((await move(old.bill_no, { to: "cash" }, pump)).statusCode, 403);
});

test("a Daily Credit bill prints and shares as a Cash bill; only PetroPro shows it as Daily Credit", async () => {
  const bill = (await sell("daily_credit", "D02", 1)).json().bill;
  const { text } = (await call("GET", `/bills/${bill.bill_no}/receipt`)).json() as { text: string };
  assert.match(text, /CASH SALES/);
  assert.doesNotMatch(text, /DAILY CREDIT/i);
  assert.doesNotMatch(text, /Auto Stand/, "no creditor's name, as on a cash bill");

  const pdf = await call("GET", `/bills/${bill.bill_no}/pdf`);
  assert.equal(pdf.statusCode, 200);

  const { token } = (await call("GET", `/bills/${bill.bill_no}/share-link`)).json();
  const shared = (await app.inject({ method: "GET", url: `/public/invoice/${bill.bill_no}?t=${token}` })).json();
  assert.equal(shared.bill.payment_type, "cash");

  // Inside PetroPro it's still traced as Daily Credit.
  assert.equal((await call("GET", `/bills/${bill.bill_no}`)).json().bill.payment_type, "daily_credit");
  assert.ok((await call("GET", "/daily-credit/D02")).json().open_bills.some((b: { bill_no: number }) => b.bill_no === bill.bill_no));
});

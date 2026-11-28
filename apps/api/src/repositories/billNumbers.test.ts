import test from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("../db/client.js");
const { usersRepo } = await import("./users.js");
const { itemsRepo } = await import("./items.js");
const { customersRepo } = await import("./customers.js");
const { billsRepo } = await import("./bills.js");
const { billNumbersRepo, finYearOf } = await import("./billNumbers.js");

usersRepo.create({ user_id: "desk", name: "Desk", password_hash: "x", role: "operator" });
itemsRepo.create({ code: "DSL", name: "DIESEL", price_wholesale: 90, price_retail: 90, purchase_value: 85, tax_percent: 0 });
customersRepo.create({ code: "C01", name: "Fleet" } as never);

const line = { item_code: "DSL", qty: 1, rate: 90, rate_pretax: 90, amount: 90, tax_percent: 0, tax_amount: 0, is_retail: true, order_line_id: null };
const bill = (payment_type: string, bill_date: string) =>
  billsRepo.create({ user_id: "desk", payment_type, customer_code: payment_type === "credit" ? "C01" : null, bill_date, lines: [line] });

test("financial years run April to March", () => {
  assert.equal(finYearOf("2026-04-01"), "2026-27");
  assert.equal(finYearOf("2027-03-31 23:59:00"), "2026-27");
  assert.equal(finYearOf("2099-12-01"), "2099-00");
});

test("by type (the default): Cash, UPI and Card share one series, Credit has its own", () => {
  assert.equal(billNumbersRepo.getMode(), "by_type");
  const cash = bill("cash", "2025-05-01 10:00:00");
  const credit = bill("credit", "2025-05-01 10:01:00");
  const upi = bill("upi", "2025-05-01 10:02:00");
  assert.deepEqual([cash.bill_number, cash.bill_series, cash.fin_year], [1, "C", "2025-26"]);
  assert.deepEqual([credit.bill_number, credit.bill_series], [1, "R"]);
  assert.deepEqual([upi.bill_number, upi.bill_series], [2, "C"]);
  assert.equal(billsRepo.findByNumber(1).length, 2, "Cash #1 and Credit #1 both found");
});

test("numbers carry on from imported Petbill bills, and start again at 1 every 1 April", () => {
  db.prepare(
    `INSERT INTO bills (bill_date, user_id, sub_total, tax_total, grand_total, payment_type, legacy_bill_no, legacy_status, bill_number, bill_series, fin_year)
     VALUES ('2025-06-01 09:00:00', 'desk', 90, 0, 90, 'cash', 500, 'C', 500, 'C', '2025-26')`,
  ).run();
  assert.equal(bill("cash", "2025-06-02 09:00:00").bill_number, 501);
  assert.equal(bill("credit", "2025-06-02 09:01:00").bill_number, 2);
  const nextYear = bill("cash", "2026-04-01 06:00:00");
  assert.deepEqual([nextYear.bill_number, nextYear.fin_year], [1, "2026-27"]);
});

test("one sequence for all bills starts above both series, and Petbill's counter can push a series up", () => {
  billNumbersRepo.setMode("single");
  const one = bill("credit", "2025-07-01 10:00:00");
  const two = bill("cash", "2025-07-01 10:01:00");
  assert.deepEqual([one.bill_number, one.bill_series, two.bill_number], [502, "S", 503]);

  billNumbersRepo.setMode("by_type");
  billNumbersRepo.raiseTo("2025-26", "R", 8245);
  billNumbersRepo.raiseTo("2025-26", "R", 10); // never moves a counter down
  assert.equal(bill("credit", "2025-07-02 10:00:00").bill_number, 8246);
  // Switching back mid-year, Cash continues above the single series' numbers.
  assert.equal(bill("cash", "2025-07-02 10:01:00").bill_number, 504);
  assert.throws(() => billNumbersRepo.setMode("weekly" as never), /by_type/);
});

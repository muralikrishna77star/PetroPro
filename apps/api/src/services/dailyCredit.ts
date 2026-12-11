import { db } from "../db/client.js";
import { customersRepo, type Customer } from "../repositories/customers.js";
import type { Bill } from "../repositories/bills.js";

/**
 * Daily Credit: petty creditors (customers.customer_category = 'daily') sold to on short credit
 * to promote sales. In Billing it is a sub type of Cash: the bill takes the next Cash series number
 * and counts with cash sales in the tax reports, on its own line, but the shift's cash in hand
 * leaves it out and it raises what the customer owes, as a credit bill does.
 *
 * Each Daily Credit bill is settled on its own. A payment (a receipt) goes to the oldest open
 * bills first, or to the bills the cashier picks first, and can settle part of a bill: the rest of
 * that bill stays due (daily_credit_settlements records what went where). Daily Creditors and
 * credit customers never mix: Credit takes only credit customers, Daily Credit only Daily
 * Creditors. The customer's credit limit caps what they may owe; 0 means no limit.
 */

export const DAILY_CREDIT = "daily_credit";

/** Paise, so balances don't drift by fractions of a paisa. */
export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** Sale types that put the bill on the customer's account (due amount, ledger, statements). */
export function postsToLedger(paymentType: string): boolean {
  return paymentType === "credit" || paymentType === DAILY_CREDIT;
}

export interface OpenDailyBill {
  bill_no: number;
  bill_number: number | null;
  bill_series: string | null;
  bill_date: string;
  vehicle_no: string | null;
  total: number;
  settled: number;
  balance: number;
}

/** Every Daily Credit bill of the customer with something still due, oldest first. */
export function openDailyBills(customerCode: string): OpenDailyBill[] {
  const rows = db
    .prepare(
      `SELECT b.bill_no, b.bill_number, b.bill_series, b.bill_date, b.vehicle_no, b.grand_total AS total,
              COALESCE((SELECT SUM(s.amount) FROM daily_credit_settlements s WHERE s.bill_no = b.bill_no), 0) AS settled
         FROM bills b
        WHERE b.customer_code = ? AND b.payment_type = '${DAILY_CREDIT}' AND b.status != 'cancelled'
        ORDER BY b.bill_date, b.bill_no`,
    )
    .all(customerCode) as unknown as Omit<OpenDailyBill, "balance">[];
  return rows
    .map((r) => ({
      ...r,
      bill_number: r.bill_number ?? null,
      bill_series: r.bill_series ?? null,
      vehicle_no: r.vehicle_no ?? null,
      total: round2(r.total),
      settled: round2(r.settled),
      balance: round2(r.total - r.settled),
    }))
    .filter((r) => r.balance > 0);
}

export interface SettlementAllocation {
  bill_no: number;
  bill_number: number | null;
  bill_date: string;
  balance_before: number;
  amount: number;
  balance_after: number;
}

export interface SettlementPlan {
  amount: number;
  allocations: SettlementAllocation[];
  /** Paid beyond the open Daily Credit bills: it lowers what the customer owes (an older
   *  balance, such as an opening balance) without settling a bill. */
  unallocated: number;
  /** What the customer owes now, and after this payment. */
  due_before: number;
  due_after: number;
}

/**
 * How `amount` would settle the customer's open Daily Credit bills: the bills in `billNos` first
 * (oldest first among them), then the oldest of the rest. A payment can't be more than the
 * customer owes.
 */
export function planSettlement(customer: Customer, amount: number, billNos: number[] = []): SettlementPlan {
  const paid = round2(amount);
  if (!(paid > 0)) throw new Error("Enter the amount paid");
  const open = openDailyBills(customer.code);
  const unknown = billNos.filter((no) => !open.some((b) => b.bill_no === no));
  if (unknown.length > 0) throw new Error(`Bill ${unknown.join(", ")} isn't an open Daily Credit bill of ${customer.code}`);

  const owed = round2(Math.max(customer.due_amount, open.reduce((s, b) => s + b.balance, 0)));
  if (paid > owed + 0.001) throw new Error(`₹${paid.toFixed(2)} is more than the ₹${owed.toFixed(2)} ${customer.code} owes`);

  const picked = new Set(billNos);
  const order = [...open.filter((b) => picked.has(b.bill_no)), ...open.filter((b) => !picked.has(b.bill_no))];
  let left = paid;
  const allocations: SettlementAllocation[] = [];
  for (const bill of order) {
    if (left <= 0) break;
    const take = round2(Math.min(left, bill.balance));
    allocations.push({
      bill_no: bill.bill_no,
      bill_number: bill.bill_number,
      bill_date: bill.bill_date,
      balance_before: bill.balance,
      amount: take,
      balance_after: round2(bill.balance - take),
    });
    left = round2(left - take);
  }
  const dueBefore = round2(customer.due_amount);
  return { amount: paid, allocations, unallocated: left, due_before: dueBefore, due_after: round2(dueBefore - paid) };
}

/** Records what a receipt settled. Runs inside the receipt's transaction (customerAccounts.ts). */
export function saveSettlements(recNo: number, plan: SettlementPlan): void {
  const insert = db.prepare("INSERT INTO daily_credit_settlements (rec_no, bill_no, amount) VALUES (?, ?, ?)");
  for (const a of plan.allocations) insert.run(recNo, a.bill_no, a.amount);
}

/**
 * Refuses a sale that breaks the Daily Credit rules, before anything posts. Credit and Daily
 * Credit each take only their own kind of customer.
 */
export function checkAccountSale(paymentType: string, customerCode: string | null | undefined, amount: number): void {
  if (paymentType === "credit") {
    if (customerCode && customersRepo.get(customerCode)?.customer_category === "daily") {
      throw new Error(`${customerCode} is a Daily Creditor: bill them as Cash → Daily Credit, not Credit`);
    }
    return;
  }
  if (paymentType !== DAILY_CREDIT) return;
  if (!customerCode) throw new Error("A Daily Credit bill needs a Daily Creditor's customer code");
  const customer = customersRepo.get(customerCode);
  if (!customer) throw new Error(`Unknown customer code: ${customerCode}`);
  const problem = dailyCreditBlock(customer, amount);
  if (problem) throw new Error(problem);
}

/** Why a Daily Credit sale of `amount` to this customer would be refused, or null. */
function dailyCreditBlock(customer: Customer, amount: number): string | null {
  if (customer.customer_category !== "daily") {
    return `${customer.code} isn't a Daily Creditor. Mark them as one in Customers first`;
  }
  if (customer.credit_limit > 0 && round2(customer.due_amount + amount) > round2(customer.credit_limit) + 0.001) {
    return `${customer.code} would owe ₹${round2(customer.due_amount + amount).toFixed(2)}, over their ₹${round2(customer.credit_limit).toFixed(2)} limit`;
  }
  return null;
}

export interface DailyCreditStatus {
  code: string;
  name: string;
  is_daily_creditor: boolean;
  due_amount: number;
  limit: number;
  open_bills: number;
  oldest_open: { bill_no: number; bill_number: number | null; date: string; balance: number } | null;
  /** Why a sale of the amount asked about would be refused; null when it's allowed. */
  blocked: string | null;
}

/** The customer's position, as Billing shows it before a Daily Credit sale of `amount`. */
export function dailyCreditStatus(customer: Customer, amount = 0): DailyCreditStatus {
  const open = openDailyBills(customer.code);
  const oldest = open[0];
  return {
    code: customer.code,
    name: customer.name,
    is_daily_creditor: customer.customer_category === "daily",
    due_amount: round2(customer.due_amount),
    limit: round2(customer.credit_limit),
    open_bills: open.length,
    oldest_open: oldest
      ? { bill_no: oldest.bill_no, bill_number: oldest.bill_number, date: oldest.bill_date.slice(0, 10), balance: oldest.balance }
      : null,
    blocked: dailyCreditBlock(customer, amount),
  };
}

export interface DailyCreditorSummary {
  code: string;
  name: string;
  phone: string | null;
  credit_limit: number;
  due_amount: number;
  open_bills: number;
  outstanding: number;
  oldest_open_date: string | null;
}

/** Every Daily Creditor with what they owe, those owing most first. */
export function dailyCreditors(): DailyCreditorSummary[] {
  const rows = db
    .prepare(
      `SELECT c.code, c.name, c.phone, c.credit_limit, c.due_amount,
              COUNT(o.bill_no) AS open_bills, COALESCE(SUM(o.balance), 0) AS outstanding,
              MIN(o.bill_date) AS oldest_open_date
         FROM customers c
         LEFT JOIN (
           SELECT b.bill_no, b.customer_code, b.bill_date,
                  b.grand_total - COALESCE((SELECT SUM(s.amount) FROM daily_credit_settlements s WHERE s.bill_no = b.bill_no), 0) AS balance
             FROM bills b
            WHERE b.payment_type = '${DAILY_CREDIT}' AND b.status != 'cancelled'
         ) o ON o.customer_code = c.code AND o.balance > 0.004
        WHERE c.customer_category = 'daily'
        GROUP BY c.code
        ORDER BY outstanding DESC, c.code`,
    )
    .all() as unknown as DailyCreditorSummary[];
  return rows.map((r) => ({
    ...r,
    phone: r.phone ?? null,
    due_amount: round2(r.due_amount),
    outstanding: round2(r.outstanding),
    oldest_open_date: r.oldest_open_date ? r.oldest_open_date.slice(0, 10) : null,
  }));
}

export interface DailyCreditPayment {
  rec_no: number;
  rec_date: string;
  amount: number;
  mode: string;
  cashier_id: string | null;
  allocations: { bill_no: number; bill_number: number | null; amount: number }[];
}

/** The customer's payments, newest first, each with the bills it settled. */
export function dailyCreditPayments(customerCode: string, limit = 100): DailyCreditPayment[] {
  const receipts = db
    .prepare("SELECT rec_no, rec_date, amount, mode, cashier_id FROM receipts WHERE customer_code = ? ORDER BY rec_date DESC, rec_no DESC LIMIT ?")
    .all(customerCode, limit) as unknown as Omit<DailyCreditPayment, "allocations">[];
  const allocations = db.prepare(
    `SELECT s.bill_no, b.bill_number, s.amount FROM daily_credit_settlements s JOIN bills b ON b.bill_no = s.bill_no
      WHERE s.rec_no = ? ORDER BY b.bill_date, s.bill_no`,
  );
  return receipts.map((r) => ({
    ...r,
    cashier_id: r.cashier_id ?? null,
    allocations: (allocations.all(r.rec_no) as unknown as DailyCreditPayment["allocations"]).map((a) => ({
      ...a,
      bill_number: a.bill_number ?? null,
    })),
  }));
}

/** A Daily Credit bill that payments have settled, even in part, can't be cancelled: the money
 *  would be left settling a bill that no longer exists. */
export function assertCancellable(bill: Bill): void {
  if (bill.payment_type !== DAILY_CREDIT) return;
  assertNothingPaid(bill, "cancelled");
}

function assertNothingPaid(bill: Bill, action: string): void {
  const row = db.prepare("SELECT COALESCE(SUM(amount), 0) AS paid FROM daily_credit_settlements WHERE bill_no = ?").get(bill.bill_no) as {
    paid: number;
  };
  if (row.paid > 0) {
    throw new Error(`₹${round2(row.paid).toFixed(2)} has already been paid against this Daily Credit bill, so it can't be ${action}`);
  }
}

export type MoveTarget = "daily_credit" | "cash";

/**
 * Moves a Cash bill to Daily Credit (the creditor said "put it on my account" after it was
 * billed), or a Daily Credit bill nothing has been paid against back to Cash. The bill keeps its
 * number: both are in the Cash series. What the customer owes follows the move, the shift's cash
 * in hand follows it too (it only counts Cash bills), and the owner and super admin may move a bill
 * of any day, a cashier only one of the open business day.
 */
export function moveBillSaleType(
  billNo: number,
  to: MoveTarget,
  customerCode: string | null | undefined,
  actor: { role: string },
  businessDate: string,
): { bill: Bill; from: string } {
  const bill = db.prepare("SELECT * FROM bills WHERE bill_no = ?").get(billNo) as unknown as Bill | undefined;
  if (!bill) throw new Error(`Bill ${billNo} not found`);
  if (bill.status === "cancelled") throw new Error("A cancelled bill can't be moved");
  if (actor.role !== "super_admin" && actor.role !== "owner" && bill.bill_date.slice(0, 10) !== businessDate) {
    throw new Error(`Only the owner can move a bill from an earlier day; this one is from ${bill.bill_date.slice(0, 10)}`);
  }

  db.exec("SAVEPOINT move_bill");
  try {
    if (to === DAILY_CREDIT) {
      if (bill.payment_type !== "cash") {
        throw new Error(`Only a Cash bill can be moved to Daily Credit; this one is ${bill.payment_type.replace("_", " ")}`);
      }
      const code = customerCode?.trim().toUpperCase();
      if (!code) throw new Error("Choose the Daily Creditor the bill goes to");
      const customer = customersRepo.get(code);
      if (!customer) throw new Error(`Unknown customer code: ${code}`);
      const problem = dailyCreditBlock(customer, bill.grand_total);
      if (problem) throw new Error(problem);
      db.prepare("UPDATE bills SET payment_type = ?, customer_code = ? WHERE bill_no = ?").run(DAILY_CREDIT, customer.code, billNo);
      customersRepo.adjustDueAmount(customer.code, bill.grand_total);
    } else {
      if (bill.payment_type !== DAILY_CREDIT) throw new Error("Only a Daily Credit bill can be moved back to Cash");
      assertNothingPaid(bill, "moved back to Cash");
      db.prepare("UPDATE bills SET payment_type = 'cash' WHERE bill_no = ?").run(billNo);
      if (bill.customer_code) customersRepo.adjustDueAmount(bill.customer_code, -bill.grand_total);
    }
    db.exec("RELEASE move_bill");
  } catch (err) {
    db.exec("ROLLBACK TO move_bill");
    db.exec("RELEASE move_bill");
    throw err;
  }
  return { bill: db.prepare("SELECT * FROM bills WHERE bill_no = ?").get(billNo) as unknown as Bill, from: bill.payment_type };
}

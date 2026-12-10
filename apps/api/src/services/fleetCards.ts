import { db } from "../db/client.js";
import { customersRepo, type Customer } from "../repositories/customers.js";
import { settingsRepo } from "../repositories/settings.js";

/**
 * Fleet Card sales: short-term credit (weekly, or within a set number of days) offered to promote
 * sales. Not in legacy Petbill, whose FLEETCARDENTRY switch only asked for a card number on the
 * vehicle. Here, with Settings → Fleet-card entry on:
 *  - customers are either credit or fleet customers, and the two never mix: Credit bills take
 *    only credit customers, Fleet Card bills only fleet customers;
 *  - a Fleet Card bill is numbered and reported as a cash sale (C series), with 'Fleet Card' as
 *    its own payment line, so the cash drawer still matches the Cash line;
 *  - it goes into the fleet customer's own ledger, and receipts pay it off, like a credit bill;
 *  - the customer's limit (credit_limit) caps what they may owe, and no new Fleet Card sale is
 *    allowed while a Fleet Card bill is unpaid for longer than their repay days.
 */

export const FLEET_CARD = "fleet_card";

/** Payment types whose bills go into the customer's ledger and raise what they owe. */
export const LEDGER_PAYMENT_TYPES = ["credit", FLEET_CARD] as const;
export const LEDGER_PAYMENT_SQL = "('credit', 'fleet_card')";

export function postsToLedger(paymentType: string): boolean {
  return paymentType === "credit" || paymentType === FLEET_CARD;
}

export function fleetCardEnabled(): boolean {
  return settingsRepo.getAll().FLEETCARDENTRY === "YES";
}

export interface FleetStatus {
  code: string;
  name: string;
  due_amount: number;
  limit: number;
  repay_days: number | null;
  /** The oldest Fleet Card bill receipts haven't fully paid, oldest first by date. */
  oldest_unpaid: { bill_no: number; bill_number: number; date: string; unpaid: number } | null;
  /** Days that bill has been unpaid, counted to the business date. */
  oldest_unpaid_days: number | null;
  /** Why a new Fleet Card sale of `amount` would be refused, or null when it's allowed. */
  blocked: string | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
}

/**
 * The oldest unpaid Fleet Card bill: receipts pay off the opening balance first, then bills
 * oldest first, the way a ledger is settled.
 */
function oldestUnpaid(code: string): FleetStatus["oldest_unpaid"] {
  const opening = (db.prepare("SELECT COALESCE(SUM(op_balance), 0) AS n FROM opening_balances WHERE customer_code = ?").get(code) as { n: number }).n;
  let paid = (db.prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM receipts WHERE customer_code = ?").get(code) as { n: number }).n;
  paid -= opening;
  const bills = db
    .prepare(
      `SELECT bill_no, COALESCE(bill_number, bill_no) AS bill_number, bill_date, grand_total, payment_type FROM bills
       WHERE customer_code = ? AND payment_type IN ${LEDGER_PAYMENT_SQL} AND status != 'cancelled'
       ORDER BY bill_date, bill_no`,
    )
    .all(code) as unknown as { bill_no: number; bill_number: number; bill_date: string; grand_total: number; payment_type: string }[];
  for (const b of bills) {
    if (paid >= b.grand_total - 0.005) {
      paid -= b.grand_total;
      continue;
    }
    const unpaid = round2(b.grand_total - Math.max(paid, 0));
    paid = 0;
    if (b.payment_type === FLEET_CARD) return { bill_no: b.bill_no, bill_number: b.bill_number, date: b.bill_date.slice(0, 10), unpaid };
  }
  return null;
}

export function fleetStatus(customer: Customer, businessDate: string, amount = 0): FleetStatus {
  const oldest = oldestUnpaid(customer.code);
  const oldestDays = oldest ? daysBetween(oldest.date, businessDate) : null;
  let blocked: string | null = null;
  if (customer.customer_type !== "fleet") {
    blocked = `${customer.code} is not a Fleet Card customer`;
  } else if (customer.repay_days != null && oldest && oldestDays != null && oldestDays > customer.repay_days) {
    blocked = `${customer.code} has a Fleet Card bill unpaid for ${oldestDays} days (bill #${oldest.bill_number} of ${oldest.date}); the limit is ${customer.repay_days} days. Take a receipt first.`;
  } else if (customer.credit_limit > 0 && customer.due_amount + amount > customer.credit_limit + 0.005) {
    blocked = `Fleet Card limit exceeded for ${customer.code}: owes ₹${customer.due_amount.toFixed(2)}, limit ₹${customer.credit_limit.toFixed(2)}`;
  }
  return {
    code: customer.code,
    name: customer.name,
    due_amount: round2(customer.due_amount),
    limit: customer.credit_limit,
    repay_days: customer.repay_days,
    oldest_unpaid: oldest,
    oldest_unpaid_days: oldestDays,
    blocked,
  };
}

/**
 * The checks a bill that goes into a customer's ledger must pass before anything posts. Credit
 * keeps its own limit check in services/billing.ts; this adds the credit/fleet separation and
 * the Fleet Card rules.
 */
export function checkAccountSale(paymentType: string, customerCode: string | null, amount: number, businessDate: string): void {
  if (paymentType === "credit") {
    const customer = customerCode ? customersRepo.get(customerCode) : undefined;
    if (customer?.customer_type === "fleet") {
      throw new Error(`${customer.code} is a Fleet Card customer. Use Fleet Card, not Credit.`);
    }
    return;
  }
  if (paymentType !== FLEET_CARD) return;
  if (!fleetCardEnabled()) throw new Error("Fleet Card sales are switched off in Settings");
  if (!customerCode) throw new Error("Fleet Card bills need a fleet customer");
  const customer = customersRepo.get(customerCode);
  if (!customer) throw new Error(`Unknown customer code: ${customerCode}`);
  const status = fleetStatus(customer, businessDate, amount);
  if (status.blocked) throw new Error(status.blocked);
}

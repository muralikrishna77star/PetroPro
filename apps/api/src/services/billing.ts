import { itemsRepo, type Item } from "../repositories/items.js";
import { vehiclesRepo } from "../repositories/vehicles.js";
import { pendingTransactionsRepo } from "../repositories/pendingTransactions.js";
import { billsRepo, type Bill, type BillLine, type NewBillLine } from "../repositories/bills.js";
import { customersRepo } from "../repositories/customers.js";
import { stockRepo } from "../repositories/stock.js";
import { auditLogsRepo } from "../repositories/auditLogs.js";
import { config } from "../config.js";
import { businessDateRepo } from "../repositories/businessDate.js";
import { mileageRepo } from "../repositories/mileage.js";
import { ordersRepo } from "../repositories/orders.js";
import { lineTotal } from "./tax.js";
import { amountInWords } from "./money.js";
import { assertCancellable, checkAccountSale, postsToLedger } from "./dailyCredit.js";

export interface ExtraLineInput {
  item_code: string;
  qty: number;
  is_retail?: boolean;
}

export interface SettleInput {
  pendingId: number;
  cashierId: string;
  paymentType: string;
  extraLines?: ExtraLineInput[];
  /** See WalkInBillInput.expectedTotal. */
  expectedTotal?: number | null;
}

export interface WalkInLineInput {
  item_code: string;
  qty: number;
  /** Set for a sale made by rupees: the line bills exactly this, and the quantity is worked out
   *  from it (`qty` is ignored). What a UPI QR code asked for and what's billed are then the same. */
  amount?: number;
  /** Sent with a bill made offline: the rate the customer was charged, when it may have changed
   *  since. Only a rate the item has or recently had is taken (see soldItem). Left out, the line is
   *  billed at the current rate. */
  rate?: number;
  /** Closing odometer reading (litres filled = qty). Paired with `odometerOpening` when the
   *  cashier records both readings for a single tank-fill; otherwise mileage falls back to the
   *  vehicle's last recorded reading (see mileageRepo.record). */
  odometer?: number;
  odometerOpening?: number;
  /** Set when this line is drawn against a specific line of a customer's pending order (a
   *  wholly different concept from `orderNo` below — see `fulfillOrderNo`). */
  orderLineId?: number;
}

export interface WalkInBillInput {
  cashierId: string;
  paymentType: string;
  customerCode?: string | null;
  vehicleNo?: string | null;
  /** Free-text credit-sale PO reference, printed on the invoice — unrelated to `fulfillOrderNo`. */
  orderNo?: string | null;
  /** Which of the customer's pending orders (repositories/orders.ts) this bill fulfills, if any. */
  fulfillOrderNo?: number;
  pumpCode?: string | null;
  /** Idempotency key for offline-queued bill submissions — see createWalkInBill's early-return
   *  below and web's lib/offlineQueue.ts. */
  clientRef?: string | null;
  /** The total on the cashier's screen. If a price changed since the screen loaded, the bill is
   *  refused rather than saved for a different amount than the customer was asked for. */
  expectedTotal?: number | null;
  lines: WalkInLineInput[];
}

export interface BillResult {
  bill: Bill;
  lines: BillLine[];
  amountInWords: string;
}

export type SettleResult = BillResult;

function applyStockForSale(lines: NewBillLine[], date: string): void {
  for (const line of lines) {
    stockRepo.applySale(line.item_code, line.qty, date);
  }
}

/** Stamps a bill with the running business date (see repositories/businessDate.ts) plus the
 *  actual time of entry, rather than the wall-clock date — so bills always post against the
 *  day that's currently open, even if it lags behind the real calendar date. */
function billTimestamp(businessDate: string): string {
  const time = new Date().toISOString().slice(11, 19);
  return `${businessDate} ${time}`;
}

/** The station's own clock, for the printed receipt. bill_date's time stays in UTC because shifts
 *  compare it with UTC timestamps to work out each shift's cash. */
function stationTime(): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: config.stationTimeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date());
}

/** How long after a price change a bill made offline at the old price is still taken. */
export const OFFLINE_RATE_DAYS = 7;

/** The item as it was sold: at `soldAt` when that's a rate it really has or recently had, so a
 *  device can't bill at a made-up price. */
function soldItem(itemCode: string, soldAt?: number | null): Item {
  const item = itemsRepo.get(itemCode);
  if (!item) throw new Error(`Unknown item code: ${itemCode}`);
  if (soldAt === undefined || soldAt === null || soldAt === item.price_retail) return item;
  if (typeof soldAt !== "number" || !(soldAt > 0) || !itemsRepo.hadPriceWithin(item.code, soldAt, OFFLINE_RATE_DAYS)) {
    throw new Error(
      `${itemCode} was sold at ₹${soldAt}, which hasn't been its rate in the last ${OFFLINE_RATE_DAYS} days (now ₹${item.price_retail}). Bill it again, then discard this one`,
    );
  }
  return { ...item, price_retail: soldAt };
}

function buildLine(itemCode: string, qty: number, orderLineId?: number, soldAt?: number | null): NewBillLine {
  return lineFor(soldItem(itemCode, soldAt), qty, orderLineId);
}

/** A line sold by rupees: bills exactly `amount`, for the litres it buys to 3 decimals. */
function buildAmountLine(itemCode: string, amount: number, soldAt?: number | null): NewBillLine {
  const item = soldItem(itemCode, soldAt);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error(`Enter an amount above 0 for ${itemCode}`);
  if (!(item.price_retail > 0)) throw new Error(`${itemCode} has no rate, so it can't be sold by amount`);
  const qty = Math.round((amount / item.price_retail) * 1000) / 1000;
  if (qty <= 0) throw new Error(`The amount is too small for ${itemCode}`);
  return lineFor(item, qty, undefined, amount);
}

function lineFor(item: Item, qty: number, orderLineId?: number, exactAmount?: number): NewBillLine {
  const totals = lineTotal(qty, item.price_retail, item.tax_percent, exactAmount);
  return {
    item_code: item.code,
    qty,
    rate: totals.rate,
    rate_pretax: totals.ratePretax,
    amount: totals.amount,
    tax_percent: totals.taxPercent,
    tax_amount: totals.taxAmount,
    is_retail: true,
    order_line_id: orderLineId ?? null,
  };
}

function checkShownTotal(expected: number | null | undefined, lines: NewBillLine[]): void {
  if (expected === undefined || expected === null) return;
  const total = lines.reduce((sum, l) => sum + l.amount, 0);
  // A paisa a line allows for rounding. A price change that small makes no difference.
  if (Math.abs(total - expected) <= 0.011 * lines.length) return;
  throw new Error(
    `A price has changed: this bill now comes to ₹${total.toFixed(2)}, not ₹${Number(expected).toFixed(2)}. It isn't saved yet. Check the new amount and save again`,
  );
}

/**
 * Headline vertical slice: an attendant's pending fuel entry becomes exactly one settled
 * bill when a cashier accepts payment (docs/ER_DIAGRAM.md — pending_transactions -> bills).
 */
export function settlePendingTransaction(input: SettleInput): SettleResult {
  const pending = pendingTransactionsRepo.get(input.pendingId);
  if (!pending) throw new Error(`Pending transaction ${input.pendingId} not found`);
  if (pending.status !== "pending") {
    throw new Error(`Pending transaction ${input.pendingId} is already ${pending.status}`);
  }

  const item = itemsRepo.get(pending.item_code);
  if (!item) throw new Error(`Unknown item code: ${pending.item_code}`);

  if (!((pending.qty ?? pending.amount ?? 0) > 0)) {
    throw new Error(`Pending transaction ${input.pendingId} has no usable quantity or amount`);
  }

  const fuelLine = pending.qty ? buildLine(pending.item_code, pending.qty) : buildAmountLine(pending.item_code, pending.amount as number);
  const qty = fuelLine.qty;
  const lines: NewBillLine[] = [fuelLine];
  for (const extra of input.extraLines ?? []) {
    lines.push(buildLine(extra.item_code, extra.qty));
  }

  checkShownTotal(input.expectedTotal, lines);

  const vehicle = vehiclesRepo.findOrCreate(pending.vehicle_no);

  const businessDate = businessDateRepo.get();
  checkAccountSale(input.paymentType, vehicle.customer_code, lines.reduce((sum, l) => sum + l.amount, 0));
  applyStockForSale(lines, businessDate);

  const bill = billsRepo.create({
    vehicle_no: vehicle.vehicle_no,
    customer_code: vehicle.customer_code,
    user_id: input.cashierId,
    payment_type: input.paymentType,
    pump_code: pending.pump_code,
    bill_date: billTimestamp(businessDate),
    local_time: stationTime(),
    lines,
  });

  pendingTransactionsRepo.markSettled(pending.id, bill.bill_no);

  if (pending.odometer && item.track_mileage) {
    mileageRepo.record({
      billNo: bill.bill_no,
      vehicleNo: vehicle.vehicle_no,
      itemCode: pending.item_code,
      odometerCurr: pending.odometer,
      qty,
    });
  }

  if (vehicle.customer_code && postsToLedger(input.paymentType)) {
    customersRepo.adjustDueAmount(vehicle.customer_code, bill.grand_total);
  }

  return {
    bill,
    lines: billsRepo.getLines(bill.bill_no),
    amountInWords: amountInWords(bill.grand_total),
  };
}

/**
 * Billing against a customer's purchase order: checks every order-tagged line up front, before
 * anything posts (the same way the credit-limit check runs before the bill exists). The bill can
 * draw on one order only, which must be the bill's customer's and still open. Each tagged line
 * must be that order's line for the same item, and the bill can't serve more than is still
 * pending. Lines not on the order are allowed only when the customer allowed extra items on it.
 */
function validateOrderFulfillment(input: WalkInBillInput, customerCode: string | null): void {
  const tagged = input.lines.filter((l) => l.orderLineId !== undefined);
  if (input.fulfillOrderNo === undefined && tagged.length === 0) return;

  // Older clients (and offline-queued bills) send only the line tags, so the order is worked out
  // from the first tagged line when the bill doesn't name one.
  let orderNo = input.fulfillOrderNo;
  if (orderNo === undefined) {
    const first = ordersRepo.getLine(tagged[0].orderLineId as number);
    if (!first) throw new Error(`Order line ${tagged[0].orderLineId} not found`);
    orderNo = first.order_no;
  }

  const order = ordersRepo.get(orderNo);
  if (!order) throw new Error(`Order ${orderNo} not found`);
  if (order.status !== "open" && order.status !== "partially_served") {
    throw new Error(`Order ${orderNo} is ${order.status.replace("_", " ")} and can't be billed`);
  }
  if (input.paymentType !== "credit") {
    throw new Error("Bills against a purchase order must be Credit sales");
  }
  if (!customerCode || order.customer_code.toUpperCase() !== customerCode.toUpperCase()) {
    throw new Error(`Order ${orderNo} belongs to a different customer`);
  }

  const servedNow = new Map<number, number>();
  for (const line of input.lines) {
    if (line.orderLineId === undefined) {
      if (!order.allow_extra_items) {
        throw new Error(`Order ${orderNo} doesn't allow additional items — ${line.item_code} isn't on the order`);
      }
      continue;
    }
    const orderLine = ordersRepo.getLine(line.orderLineId);
    if (!orderLine) throw new Error(`Order line ${line.orderLineId} not found`);
    if (orderLine.order_no !== orderNo) {
      throw new Error(`Order line ${line.orderLineId} does not belong to order ${orderNo}`);
    }
    if (orderLine.item_code !== line.item_code) {
      throw new Error(`Order line ${line.orderLineId} is for ${orderLine.item_code}, not ${line.item_code}`);
    }
    // Two bill lines can draw on the same order line, so the room left is checked on their sum.
    const total = (servedNow.get(orderLine.id) ?? 0) + line.qty;
    servedNow.set(orderLine.id, total);
    if (orderLine.qty_served + total > orderLine.qty_ordered + 1e-9) {
      throw new Error(`Fulfilling ${total} would exceed the ordered quantity for order line ${line.orderLineId}`);
    }
  }
}

/**
 * Direct cashier walk-in billing (Phase 2) — no attendant pending-transaction involved, e.g. a
 * customer buying lubricants/accessories at the counter, or a cash/credit fuel sale entered
 * straight by the cashier.
 */
export function createWalkInBill(input: WalkInBillInput): BillResult {
  // Idempotent retry: an offline-queued bill synced twice (e.g. the sync succeeded but the
  // client never saw the response) must resolve to the one bill already created, not a duplicate.
  if (input.clientRef) {
    const existing = billsRepo.getByClientRef(input.clientRef);
    if (existing) {
      return {
        bill: existing,
        lines: billsRepo.getLines(existing.bill_no),
        amountInWords: amountInWords(existing.grand_total),
      };
    }
  }

  if (input.lines.length === 0) {
    throw new Error("A bill needs at least one line");
  }

  for (const line of input.lines) {
    if (line.odometerOpening !== undefined && line.odometer !== undefined && line.odometer <= line.odometerOpening) {
      throw new Error(`Closing odometer must be greater than opening odometer for ${line.item_code}`);
    }
  }

  // Checked before the vehicle is looked up, since a new vehicle is added under this customer.
  if (input.customerCode && !customersRepo.get(input.customerCode)) {
    throw new Error(`Unknown customer code: ${input.customerCode}`);
  }
  // A number typed with different spacing/case resolves to the vehicle on file; a new number is
  // added to the vehicle master under the bill's customer (see vehiclesRepo.findOrCreate).
  const vehicle = input.vehicleNo?.trim()
    ? vehiclesRepo.findOrCreate(input.vehicleNo, input.customerCode ?? null)
    : undefined;
  const customerCode = input.customerCode ?? vehicle?.customer_code ?? null;

  validateOrderFulfillment(input, customerCode);

  const lines = input.lines.map((l) => {
    if (l.amount === undefined || l.amount === null) return buildLine(l.item_code, l.qty, l.orderLineId, l.rate);
    if (l.orderLineId !== undefined) throw new Error("A purchase order line is billed by quantity, not amount");
    return buildAmountLine(l.item_code, l.amount, l.rate);
  });
  checkShownTotal(input.expectedTotal, lines);
  const grandTotal = lines.reduce((sum, l) => sum + l.amount, 0);

  if (input.paymentType === "credit") {
    if (!customerCode) throw new Error("Credit bills require a customer");
    const customer = customersRepo.get(customerCode);
    if (!customer) throw new Error(`Unknown customer code: ${customerCode}`);
    if (customer.credit_limit > 0 && customer.due_amount + grandTotal > customer.credit_limit) {
      throw new Error(`Credit limit exceeded for customer ${customerCode}`);
    }
  }

  checkAccountSale(input.paymentType, customerCode, grandTotal);

  const businessDate = businessDateRepo.get();
  applyStockForSale(lines, businessDate);

  const bill = billsRepo.create({
    vehicle_no: vehicle?.vehicle_no ?? null,
    customer_code: customerCode,
    user_id: input.cashierId,
    payment_type: input.paymentType,
    order_no: input.orderNo ?? null,
    pump_code: input.pumpCode ?? null,
    bill_date: billTimestamp(businessDate),
    local_time: stationTime(),
    client_ref: input.clientRef ?? null,
    lines,
  });

  // On record for the owner: this bill went in at a rate that had already changed.
  const oldRates = input.lines.flatMap((l) => {
    const now = itemsRepo.get(l.item_code)?.price_retail;
    return typeof l.rate === "number" && l.rate !== now ? [{ item_code: l.item_code, rate: l.rate, current_rate: now }] : [];
  });
  if (oldRates.length > 0) {
    auditLogsRepo.record({
      user_id: input.cashierId,
      action: "offline_bill_at_old_rate",
      entity_type: "bill",
      entity_id: bill.bill_no,
      details: { lines: oldRates },
    });
  }

  if (vehicle) {
    for (const [i, inputLine] of input.lines.entries()) {
      if (inputLine.odometer && itemsRepo.get(inputLine.item_code)?.track_mileage) {
        mileageRepo.record({
          billNo: bill.bill_no,
          vehicleNo: vehicle.vehicle_no,
          itemCode: inputLine.item_code,
          odometerOpening: inputLine.odometerOpening,
          odometerCurr: inputLine.odometer,
          qty: lines[i].qty,
        });
      }
    }
  }

  if (customerCode && postsToLedger(input.paymentType)) {
    customersRepo.adjustDueAmount(customerCode, bill.grand_total);
  }

  for (const [i, inputLine] of input.lines.entries()) {
    if (inputLine.orderLineId !== undefined) {
      ordersRepo.applyFulfillment(inputLine.orderLineId, lines[i].qty);
    }
  }

  return {
    bill,
    lines: billsRepo.getLines(bill.bill_no),
    amountInWords: amountInWords(bill.grand_total),
  };
}

/** Legacy BILLCNCS: cancels a bill, reverses stock and any credit due-amount it posted. */
export function cancelBill(billNo: number, cancelledBy: string): Bill {
  const bill = billsRepo.get(billNo);
  if (!bill) throw new Error(`Bill ${billNo} not found`);
  if (bill.status === "cancelled") throw new Error(`Bill ${billNo} is already cancelled`);
  assertCancellable(bill);

  const lines = billsRepo.getLines(billNo);
  const saleDate = bill.bill_date.slice(0, 10);
  for (const line of lines) {
    stockRepo.reverseSale(line.item_code, line.qty, saleDate);
  }

  if (bill.customer_code && postsToLedger(bill.payment_type)) {
    customersRepo.adjustDueAmount(bill.customer_code, -bill.grand_total);
  }

  // Whatever this bill served off a purchase order is pending on that order again.
  for (const line of lines) {
    if (line.order_line_id != null) ordersRepo.reverseFulfillment(line.order_line_id, line.qty);
  }

  return billsRepo.cancel(billNo, cancelledBy) as Bill;
}

import { db } from "../db/client.js";
import { billNumbersRepo, finYearOf, seriesFor } from "./billNumbers.js";

export interface Bill {
  bill_no: number;
  bill_date: string;
  vehicle_no: string | null;
  customer_code: string | null;
  user_id: string | null;
  sub_total: number;
  tax_total: number;
  grand_total: number;
  payment_type: string;
  status: string;
  cancelled_by: string | null;
  cancelled_at: string | null;
  order_no: string | null;
  pump_code: string | null;
  client_ref: string | null;
  /** The time on the station's clock, for receipts. Empty on bills made before this column existed. */
  local_time: string | null;
  /** The number Petbill gave an imported bill. PetroPro's own bill_no is a new one. */
  legacy_bill_no: number | null;
  /** Petbill's bill type, C, R or K. Each has its own number counter, so the number alone repeats. */
  legacy_status: string | null;
  /** The number printed on the bill (repositories/billNumbers.ts): per financial year and series,
   *  so it can repeat across series and years. bill_no is the internal id. */
  bill_number: number | null;
  /** C cash (and UPI/card), R credit, S single series, K Petbill kerosene, P PetroPro's numbering
   *  from before printed numbers. */
  bill_series: string | null;
  fin_year: string | null;
}

export interface BillLine {
  id: number;
  bill_no: number;
  item_code: string;
  qty: number;
  rate: number;
  rate_pretax: number;
  amount: number;
  tax_percent: number;
  tax_amount: number;
  is_retail: number;
  service_charge: number;
  order_line_id: number | null;
}

export interface NewBillLine {
  item_code: string;
  qty: number;
  rate: number;
  rate_pretax: number;
  amount: number;
  tax_percent: number;
  tax_amount: number;
  is_retail?: boolean;
  service_charge?: number;
  /** Set when this line fulfills part of a customer's pending order (services/orders.ts). */
  order_line_id?: number | null;
}

export interface NewBill {
  vehicle_no?: string | null;
  customer_code?: string | null;
  user_id: string;
  payment_type: string;
  order_no?: string | null;
  pump_code?: string | null;
  /** Defaults to the DB's `datetime('now')` when omitted (see schema.ts) — pass explicitly to
   *  stamp a bill against the running business date rather than the wall-clock date. */
  bill_date?: string;
  local_time?: string | null;
  /** Idempotency key for offline-queued submissions (see web's lib/offlineQueue.ts) — a retried
   *  sync attempt with the same client_ref must not create a second bill. Same shape as
   *  pending_transactions.client_ref. */
  client_ref?: string | null;
  lines: NewBillLine[];
}

export const billsRepo = {
  get(billNo: number): Bill | undefined {
    return db.prepare("SELECT * FROM bills WHERE bill_no = ?").get(billNo) as Bill | undefined;
  },

  /** Bills printed with this number, newest first: a number repeats across series (Cash/Credit)
   *  and financial years, so the Billing screen's lookup lets the cashier pick. */
  findByNumber(number: number, limit = 10): Bill[] {
    return db
      .prepare("SELECT * FROM bills WHERE bill_number = ? ORDER BY fin_year DESC, bill_date DESC LIMIT ?")
      .all(number, limit) as unknown as Bill[];
  },

  getLines(billNo: number): BillLine[] {
    return db.prepare("SELECT * FROM bill_lines WHERE bill_no = ? ORDER BY id").all(billNo) as unknown as BillLine[];
  },

  /** Used by createWalkInBill's idempotency check — a retried offline-queue sync with a
   *  previously-seen client_ref returns the bill that already exists instead of creating a
   *  duplicate. */
  getByClientRef(clientRef: string): Bill | undefined {
    return db.prepare("SELECT * FROM bills WHERE client_ref = ?").get(clientRef) as Bill | undefined;
  },

  /** Creates a bill + its lines as a single unit. Not wrapped in an app-level transaction
   *  helper because node:sqlite's DatabaseSync has no transaction() API — BEGIN/COMMIT are
   *  issued directly so a failed line insert rolls back the whole bill. */
  create(input: NewBill): Bill {
    const subTotal = input.lines.reduce((sum, l) => sum + l.amount - l.tax_amount, 0);
    const taxTotal = input.lines.reduce((sum, l) => sum + l.tax_amount, 0);
    const grandTotal = subTotal + taxTotal;

    db.exec("BEGIN");
    try {
      const finYear = finYearOf(input.bill_date ?? new Date().toISOString());
      const series = seriesFor(billNumbersRepo.getMode(), input.payment_type);
      const billNumber = billNumbersRepo.take(finYear, series);
      const billResult = input.bill_date
        ? db
            .prepare(
              `INSERT INTO bills (vehicle_no, customer_code, user_id, sub_total, tax_total, grand_total, payment_type, order_no, pump_code, bill_date, client_ref, entered_at, bill_number, bill_series, fin_year)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, ?)`,
            )
            .run(
              input.vehicle_no ?? null,
              input.customer_code ?? null,
              input.user_id,
              subTotal,
              taxTotal,
              grandTotal,
              input.payment_type,
              input.order_no ?? null,
              input.pump_code ?? null,
              input.bill_date,
              input.client_ref ?? null,
              billNumber,
              series,
              finYear,
            )
        : db
            .prepare(
              `INSERT INTO bills (vehicle_no, customer_code, user_id, sub_total, tax_total, grand_total, payment_type, order_no, pump_code, client_ref, entered_at, bill_number, bill_series, fin_year)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, ?)`,
            )
            .run(
              input.vehicle_no ?? null,
              input.customer_code ?? null,
              input.user_id,
              subTotal,
              taxTotal,
              grandTotal,
              input.payment_type,
              input.order_no ?? null,
              input.pump_code ?? null,
              input.client_ref ?? null,
              billNumber,
              series,
              finYear,
            );
      const billNo = Number(billResult.lastInsertRowid);
      if (input.local_time) db.prepare("UPDATE bills SET local_time = ? WHERE bill_no = ?").run(input.local_time, billNo);

      const insertLine = db.prepare(
        `INSERT INTO bill_lines (
          bill_no, item_code, qty, rate, rate_pretax, amount, tax_percent, tax_amount, is_retail, service_charge, order_line_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const line of input.lines) {
        insertLine.run(
          billNo,
          line.item_code,
          line.qty,
          line.rate,
          line.rate_pretax,
          line.amount,
          line.tax_percent,
          line.tax_amount,
          line.is_retail === false ? 0 : 1,
          line.service_charge ?? 0,
          line.order_line_id ?? null,
        );
      }

      db.exec("COMMIT");
      return billsRepo.get(billNo) as Bill;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  },

  /** Legacy BILLCNCS: cancellation marks the bill status='C' (here 'cancelled') plus a
   *  cancelling-user + timestamp audit trail; the original bill/lines are kept, not deleted. */
  cancel(billNo: number, cancelledBy: string): Bill | undefined {
    db.prepare(
      `UPDATE bills SET status = 'cancelled', cancelled_by = ?, cancelled_at = datetime('now')
       WHERE bill_no = ?`,
    ).run(cancelledBy, billNo);
    return billsRepo.get(billNo);
  },

  /** Legacy PREVBILL: last-bill lookup for duplicate/reprint, optionally scoped to a vehicle
   *  or customer. */
  getLast(filter: { vehicleNo?: string; customerCode?: string } = {}): Bill | undefined {
    if (filter.vehicleNo) {
      return db
        .prepare("SELECT * FROM bills WHERE vehicle_no = ? ORDER BY bill_no DESC LIMIT 1")
        .get(filter.vehicleNo) as Bill | undefined;
    }
    if (filter.customerCode) {
      return db
        .prepare("SELECT * FROM bills WHERE customer_code = ? ORDER BY bill_no DESC LIMIT 1")
        .get(filter.customerCode) as Bill | undefined;
    }
    return db.prepare("SELECT * FROM bills ORDER BY bill_no DESC LIMIT 1").get() as Bill | undefined;
  },

  /** Most recent N bills (headers only, no lines) — powers the billing screen's "recent bills"
   *  reference panel, so a cashier can glance back without leaving the entry screen. */
  listRecent(limit: number): Bill[] {
    return db.prepare("SELECT * FROM bills ORDER BY bill_no DESC LIMIT ?").all(limit) as unknown as Bill[];
  },
};

import { db } from "../db/client.js";

export interface Customer {
  code: string;
  joined_on: string | null;
  name: string;
  address: string | null;
  print_name: string | null;
  phone: string | null;
  due_amount: number;
  credit_limit: number;
  service_charge: number;
  tin_no: string | null;
  gst_no: string | null;
  email: string | null;
  report_style: "legacy" | "modern";
  /** 'fleet': a Fleet Card customer (services/fleetCards.ts), never billed on Credit. */
  customer_type: "credit" | "fleet";
  /** Fleet customers: days a Fleet Card bill may stay unpaid before new Fleet Card sales stop. */
  repay_days: number | null;
}

export type CustomerWithAuth = Customer & { password_hash: string | null; password_enc: string | null; google_sub: string | null };

export type CustomerInput = Omit<Customer, "due_amount" | "report_style" | "customer_type" | "repay_days"> & {
  due_amount?: number;
  customer_type?: "credit" | "fleet";
  repay_days?: number | null;
};

/** Explicit column list (never `SELECT *`) so `password_hash` never rides along on a plain
 *  `get()`/`list()` and leaks into a JSON response the way `usersRepo` guards against too. */
const CUSTOMER_COLUMNS =
  "code, joined_on, name, address, print_name, phone, due_amount, credit_limit, service_charge, tin_no, gst_no, email, report_style, customer_type, repay_days";

function repayDays(value: number | null | undefined): number | null {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export const customersRepo = {
  list(): Customer[] {
    return db
      .prepare(`SELECT ${CUSTOMER_COLUMNS} FROM customers ORDER BY code`)
      .all() as unknown as Customer[];
  },

  get(code: string): Customer | undefined {
    return db
      .prepare(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE code = ?`)
      .get(code) as Customer | undefined;
  },

  /** Includes `password_hash` — only for the customer login route, never returned as-is over the API. */
  getWithAuth(code: string): CustomerWithAuth | undefined {
    return db.prepare("SELECT * FROM customers WHERE code = ?").get(code) as CustomerWithAuth | undefined;
  },

  getByEmail(email: string): CustomerWithAuth | undefined {
    return db.prepare("SELECT * FROM customers WHERE email = ?").get(email) as CustomerWithAuth | undefined;
  },

  /**
   * The customer a portal sign-in names: an email (anything with '@', any case) or a customer code,
   * exact first, then in any case when only one customer matches. Includes `password_hash`.
   */
  getByLogin(login: string): CustomerWithAuth | undefined {
    const value = login.trim();
    if (!value) return undefined;
    if (value.includes("@")) {
      const rows = db.prepare("SELECT * FROM customers WHERE lower(email) = lower(?)").all(value) as unknown as CustomerWithAuth[];
      return rows.length === 1 ? rows[0] : undefined;
    }
    const exact = db.prepare("SELECT * FROM customers WHERE code = ?").get(value) as CustomerWithAuth | undefined;
    if (exact) return exact;
    const rows = db.prepare("SELECT * FROM customers WHERE upper(code) = upper(?)").all(value) as unknown as CustomerWithAuth[];
    return rows.length === 1 ? rows[0] : undefined;
  },

  create(input: CustomerInput): Customer {
    db.prepare(
      `INSERT INTO customers (
        code, joined_on, name, address, print_name, phone, due_amount, credit_limit,
        service_charge, tin_no, gst_no, email, report_style, customer_type, repay_days
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'modern', ?, ?)`,
    ).run(
      input.code,
      input.joined_on ?? null,
      input.name,
      input.address ?? null,
      input.print_name ?? null,
      input.phone ?? null,
      input.due_amount ?? 0,
      input.credit_limit ?? 0,
      input.service_charge ?? 0,
      input.tin_no ?? null,
      input.gst_no ?? null,
      input.email?.trim() || null,
      input.customer_type === "fleet" ? "fleet" : "credit",
      repayDays(input.repay_days),
    );
    return customersRepo.get(input.code) as Customer;
  },

  /** Type and repay days keep their current values when the input leaves them out. */
  update(code: string, input: Omit<CustomerInput, "code">): Customer | undefined {
    const current = customersRepo.get(code);
    if (!current) return undefined;
    const type = input.customer_type === undefined ? current.customer_type : input.customer_type === "fleet" ? "fleet" : "credit";
    const days = input.repay_days === undefined ? current.repay_days : repayDays(input.repay_days);
    db.prepare("UPDATE customers SET customer_type = ?, repay_days = ? WHERE code = ?").run(type, days, code);
    db.prepare(
      `UPDATE customers SET
        joined_on = ?, name = ?, address = ?, print_name = ?, phone = ?, credit_limit = ?,
        service_charge = ?, tin_no = ?, gst_no = ?, email = ?
      WHERE code = ?`,
    ).run(
      input.joined_on ?? null,
      input.name,
      input.address ?? null,
      input.print_name ?? null,
      input.phone ?? null,
      input.credit_limit ?? 0,
      input.service_charge ?? 0,
      input.tin_no ?? null,
      input.gst_no ?? null,
      input.email?.trim() || null,
      code,
    );
    return customersRepo.get(code);
  },

  setReportStyle(code: string, style: "legacy" | "modern"): Customer | undefined {
    db.prepare("UPDATE customers SET report_style = ? WHERE code = ?").run(style, code);
    return customersRepo.get(code);
  },

  /** `passwordEnc` is the encrypted copy staff can look up; null clears it (none to show). */
  setPasswordHash(code: string, passwordHash: string, passwordEnc: string | null = null): void {
    db.prepare("UPDATE customers SET password_hash = ?, password_enc = ? WHERE code = ?").run(passwordHash, passwordEnc, code);
  },

  adjustDueAmount(code: string, delta: number): void {
    db.prepare("UPDATE customers SET due_amount = due_amount + ? WHERE code = ?").run(delta, code);
  },

  setDueAmount(code: string, amount: number): void {
    db.prepare("UPDATE customers SET due_amount = ? WHERE code = ?").run(amount, code);
  },
};

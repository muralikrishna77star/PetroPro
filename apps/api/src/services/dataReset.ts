import { db } from "../db/client.js";
import { createBackup, type BackupFile } from "./backup.js";

export interface ResetSummary {
  backup: BackupFile;
  clearedTables: string[];
  finYearStart: string;
}

/** Transactional/history tables — cleared on a "go live" reset. Deliberately excludes setup
 *  data (groups, items, customers, vehicles, pumps, tenants, settings, users):
 *  that's the client's configuration work, not demo history, and shouldn't be lost.
 *
 *  Order matters here — `PRAGMA foreign_keys = ON` (schema.ts) means a parent row can't be
 *  deleted while a child still references it, so every table referencing a cleared one must be
 *  in this list, before it: bill_lines/pending_transactions/mileage_log before bills;
 *  bill_lines (already gone) before order_lines; order_lines before orders.
 *  dataReset.test.ts checks this against every foreign key in the schema. */
export const TRANSACTIONAL_TABLES = [
  // Points at bills, so it goes before them.
  "auto_cash_sales",
  // Points at bills and receipts: what each Daily Credit payment settled.
  "daily_credit_settlements",
  // Points at bills: invoices sent to customers.
  "communication_log",
  "bill_lines",
  "pending_transactions",
  "mileage_log",
  "print_jobs",
  "print_station_tests",
  "bills",
  "order_lines",
  "orders",
  "stock_daybook",
  "purchases",
  "receipts",
  "audit_logs",
  // Before shifts, which a reading points at. Its photo files stay on disk, so restoring the
  // backup taken first brings the readings back with their photos.
  "pump_readings",
  "dip_readings",
  "shifts",
  "opening_balances",
  // The numbers printed on bills (repositories/billNumbers.ts), so they start again at 1 too.
  "bill_number_counters",
];

/**
 * "Start using the app for real, from today" — clears every transactional/history table (real
 * legacy demo data, test bills, etc.) while keeping everything the client configured (catalog,
 * customers, pumps, tenant identity, users). Auto-backs-up first via the existing backup
 * mechanism, so this is recoverable even though it's otherwise irreversible. Resets bill/purchase/
 * receipt numbering back to 1 (sqlite_sequence and bill_number_counters) so the client's first real bill is #1, not a
 * continuation of demo numbering. Also resets every customer's due_amount to 0 (accrued from
 * demo bills, not real debt) and bumps the financial year start to today.
 */
export function resetTransactionalData(): ResetSummary {
  const backup = createBackup();

  db.exec("BEGIN");
  try {
    for (const table of TRANSACTIONAL_TABLES) {
      db.exec(`DELETE FROM ${table}`);
    }
    db.exec("UPDATE customers SET due_amount = 0");

    // Tables without an AUTOINCREMENT key have no row here, so naming them does nothing.
    const placeholders = TRANSACTIONAL_TABLES.map(() => "?").join(",");
    db.prepare(`DELETE FROM sqlite_sequence WHERE name IN (${placeholders})`).run(...TRANSACTIONAL_TABLES);

    const finYearStart = new Date().toISOString().slice(0, 10);
    db.prepare("UPDATE fin_years SET fin_year_start = ? WHERE id = 1").run(finYearStart);
    db.prepare("UPDATE business_date SET running_date = ? WHERE id = 1").run(finYearStart);

    db.exec("COMMIT");
    return { backup, clearedTables: TRANSACTIONAL_TABLES, finYearStart };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

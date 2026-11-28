import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { db } from "../db/client.js";
import { readDbfRows, type DbfRow } from "../dbf/reader.js";
import { itemsRepo } from "../repositories/items.js";
import { customersRepo } from "../repositories/customers.js";
import { usersRepo } from "../repositories/users.js";
import { tenantsRepo } from "../repositories/tenants.js";
import { vehiclesRepo, vehicleKey } from "../repositories/vehicles.js";
import { businessToday } from "../repositories/businessDate.js";
import { billNumbersRepo, finYearOf } from "../repositories/billNumbers.js";
import { auditLogsRepo } from "../repositories/auditLogs.js";
import { hashPassword } from "./auth.js";
import { createBackup } from "./backup.js";
import { analyze, parseLegacyFilename, type LegacyFilePeriod } from "./legacyImport.js";

/**
 * Refresh from a whole Petbill (FoxPro) work folder: brings the masters up to date (groups, items,
 * customers with their dues, vehicles and fleet cards, users with their Petbill passwords, the
 * station's name), then REPLACES every transaction PetroPro holds from `from` onward — bills,
 * stock day-book, purchases, receipts and mileage — with Petbill's, up to Petbill's own business
 * date (DATESTAT.DBF).
 *
 * The transaction files go through the same per-file analysis as the Legacy Import screen
 * (services/legacyImport.ts), run after the period has been cleared. Everything happens in one
 * transaction: a preview runs it all and rolls back, so what's previewed is what gets written; the
 * real run takes a backup first.
 */

export const MASTER_FILES = [
  "GROUP.DBF",
  "ITEM.DBF",
  "CUSTOMER.DBF",
  "VEH_DET.DBF",
  "USERTAB.DBF",
  "DATESTAT.DBF",
  "HEADINGS.DBF",
  "SETTINGS.DBF",
  "BILLNO.DBF",
];
const REQUIRED_MASTERS = ["GROUP.DBF", "ITEM.DBF", "CUSTOMER.DBF", "VEH_DET.DBF", "USERTAB.DBF", "DATESTAT.DBF"];
const SESSION_PATTERN = /^[a-f0-9-]{8,64}$/;
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

export class LegacyRefreshError extends Error {}

export interface TableCounts {
  bills: number;
  bill_lines: number;
  stock_days: number;
  purchases: number;
  receipts: number;
  mileage: number;
}

export interface MasterChange {
  table: string;
  added: number;
  updated: number;
  unchanged: number;
  skipped: number;
}

export interface RefreshFileResult {
  filename: string;
  kind: string | null;
  period: string | null;
  rows: number;
  imported: number;
  lines: number;
  amount: number;
  skipped: { reason: string; count: number; examples: string[] }[];
  notes: string[];
}

export interface RefreshReport {
  from: string;
  to: string;
  committed: boolean;
  backup: string | null;
  /** PetroPro's billing date after the refresh: Petbill's current bill date (DATESTAT.DBF). */
  business_date: string;
  /** Petbill's stock rows for that still-open day, brought in open so PetroPro's bills add on. */
  open_day_stock: number;
  /** The next printed bill numbers after the refresh, continuing Petbill's (BILLNO.DBF). */
  next_bill_numbers: { fin_year: string; cash: number; credit: number };
  missing_files: string[];
  removed: TableCounts & { pending_transactions: number };
  masters: MasterChange[];
  users: { user_id: string; name: string; action: "added" | "updated"; role: string; password: "legacy" | "unchanged" | "temporary" }[];
  user_notes: string[];
  files: RefreshFileResult[];
  after: TableCounts;
}

function str(row: DbfRow, key: string): string {
  const v = row[key];
  return v === null || v === undefined ? "" : String(v).trim();
}

function num(row: DbfRow, key: string): number {
  const v = row[key];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

// ---------- staging uploaded files ----------

function stagingDir(session: string): string {
  if (!SESSION_PATTERN.test(session)) throw new LegacyRefreshError("Invalid upload session");
  return path.join(os.tmpdir(), "petropro-refresh", session);
}

/** The names this refresh reads: the master tables and Petbill's dated transaction files. Anything
 *  else in the folder is ignored rather than stored. */
export function acceptsFile(filename: string): boolean {
  const name = filename.trim().toUpperCase();
  return MASTER_FILES.includes(name) || parseLegacyFilename(name) !== null;
}

export function stageFile(session: string, filename: string, content: Buffer): void {
  const name = path.basename(filename).trim().toUpperCase();
  if (!acceptsFile(name)) throw new LegacyRefreshError(`${filename} isn't a file the refresh uses`);
  const dir = stagingDir(session);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
}

export function discardStaged(session: string): void {
  fs.rmSync(stagingDir(session), { recursive: true, force: true });
}

// ---------- window planning ----------

function petbillBusinessDate(dir: string): string {
  for (const row of readDbfRows(path.join(dir, "DATESTAT.DBF"))) {
    const v = row.DATEHLD;
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  }
  throw new LegacyRefreshError("DATESTAT.DBF has no business date (DATEHLD)");
}

/** The transaction files the window needs: each month's bills and stock, and the mileage file of
 *  each financial year (MAGE<yy> is numbered by the year an April-March year starts). */
function expectedFiles(from: string, to: string): string[] {
  const names: string[] = [];
  const years = new Set<number>();
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  while (`${y}-${String(m).padStart(2, "0")}` <= to.slice(0, 7)) {
    const yy = String(y).slice(-2);
    names.push(`${MONTHS[m - 1]}BIL${yy}.DBF`, `${MONTHS[m - 1]}STK${yy}.DBF`);
    years.add(m >= 4 ? y : y - 1);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  for (const fy of years) names.push(`MAGE${String(fy).slice(-2)}.DBF`);
  return names;
}

function overlaps(period: LegacyFilePeriod, from: string, to: string): boolean {
  return period.to >= from && period.from <= to;
}

const KIND_ORDER = { sales: 0, stock: 1, purchases: 2, receipts: 3, mileage: 4 } as const;

// ---------- counting ----------

function countsFrom(from: string): TableCounts {
  const one = (sql: string) => (db.prepare(sql).get(from) as { n: number }).n;
  return {
    bills: one("SELECT COUNT(*) AS n FROM bills WHERE date(bill_date) >= ?"),
    bill_lines: one("SELECT COUNT(*) AS n FROM bill_lines l JOIN bills b ON b.bill_no = l.bill_no WHERE date(b.bill_date) >= ?"),
    stock_days: one("SELECT COUNT(DISTINCT sdate) AS n FROM stock_daybook WHERE sdate >= ?"),
    purchases: one("SELECT COUNT(*) AS n FROM purchases WHERE date(pur_date) >= ?"),
    receipts: one("SELECT COUNT(*) AS n FROM receipts WHERE date(rec_date) >= ?"),
    mileage: one("SELECT COUNT(*) AS n FROM mileage_log m JOIN bills b ON b.bill_no = m.bill_no WHERE date(b.bill_date) >= ?"),
  };
}

// ---------- masters ----------

function change(table: string): MasterChange {
  return { table, added: 0, updated: 0, unchanged: 0, skipped: 0 };
}

function refreshGroups(dir: string): MasterChange {
  const c = change("Groups");
  for (const row of readDbfRows(path.join(dir, "GROUP.DBF"))) {
    const code = str(row, "GROUP_CODE");
    if (!code) {
      c.skipped++;
      continue;
    }
    const name = str(row, "DESC") || code;
    const existing = db.prepare("SELECT name FROM groups WHERE code = ?").get(code) as { name: string } | undefined;
    if (!existing) {
      db.prepare("INSERT INTO groups (code, name) VALUES (?, ?)").run(code, name);
      c.added++;
    } else if (existing.name !== name) {
      db.prepare("UPDATE groups SET name = ? WHERE code = ?").run(name, code);
      c.updated++;
    } else c.unchanged++;
  }
  return c;
}

function refreshItems(dir: string): MasterChange {
  const c = change("Items");
  for (const row of readDbfRows(path.join(dir, "ITEM.DBF"))) {
    const code = str(row, "ICODE");
    if (!code) {
      c.skipped++;
      continue;
    }
    const groupCode = str(row, "GROUP_CODE") || null;
    const next = {
      name: str(row, "IDESC") || code,
      group_code: groupCode && db.prepare("SELECT 1 FROM groups WHERE code = ?").get(groupCode) ? groupCode : null,
      price_wholesale: num(row, "IPRICEW"),
      price_retail: num(row, "IPRICER"),
      purchase_value: num(row, "PUR_VAL"),
      track_mileage: str(row, "MAGE").toUpperCase() === "Y",
      tax_percent: num(row, "TAX_PER"),
    };
    const existing = itemsRepo.get(code);
    if (!existing) {
      itemsRepo.create({ code, ...next });
      c.added++;
      continue;
    }
    const same =
      existing.name === next.name &&
      existing.group_code === next.group_code &&
      existing.price_wholesale === next.price_wholesale &&
      existing.price_retail === next.price_retail &&
      existing.purchase_value === next.purchase_value &&
      Boolean(existing.track_mileage) === next.track_mileage &&
      existing.tax_percent === next.tax_percent;
    if (same) {
      c.unchanged++;
      continue;
    }
    // The HSN code is PetroPro's own (Petbill has none), so it's kept.
    itemsRepo.update(code, { ...next, hsn_code: existing.hsn_code ?? null });
    c.updated++;
  }
  return c;
}

/** Petbill's figures (dues, credit limit, service charge) replace PetroPro's. Text details only
 *  replace PetroPro's when Petbill has one, so a phone number or e-mail added in PetroPro survives
 *  a blank in Petbill. */
function refreshCustomers(dir: string): MasterChange {
  const c = change("Customers");
  for (const row of readDbfRows(path.join(dir, "CUSTOMER.DBF"))) {
    const code = str(row, "CUST_CODE");
    if (!code) {
      c.skipped++;
      continue;
    }
    const text = (key: string) => str(row, key) || null;
    const phone = row.PHONE ? String(row.PHONE).trim() || null : null;
    const joined = typeof row.DOJ === "string" && row.DOJ ? row.DOJ : null;
    const existing = customersRepo.get(code);
    if (!existing) {
      customersRepo.create({
        code,
        joined_on: joined,
        name: str(row, "NAME") || code,
        address: text("ADDRESS"),
        print_name: text("PRINT"),
        phone,
        due_amount: num(row, "DUE_AMT"),
        credit_limit: num(row, "CR_LMT"),
        service_charge: num(row, "SER_CHG"),
        tin_no: text("TINNO"),
        gst_no: text("GSTNO"),
        email: null,
      });
      c.added++;
      continue;
    }
    const next = {
      joined_on: joined ?? existing.joined_on,
      name: str(row, "NAME") || existing.name,
      address: text("ADDRESS") ?? existing.address,
      print_name: text("PRINT") ?? existing.print_name,
      phone: phone ?? existing.phone,
      credit_limit: num(row, "CR_LMT"),
      service_charge: num(row, "SER_CHG"),
      tin_no: text("TINNO") ?? existing.tin_no,
      gst_no: text("GSTNO") ?? existing.gst_no,
      email: existing.email,
    };
    const due = num(row, "DUE_AMT");
    const same =
      (Object.keys(next) as (keyof typeof next)[]).every((k) => existing[k] === next[k]) &&
      Math.abs(existing.due_amount - due) < 0.005;
    if (same) {
      c.unchanged++;
      continue;
    }
    customersRepo.update(code, next);
    customersRepo.setDueAmount(code, due);
    c.updated++;
  }
  return c;
}

/** VEH_DET.DBF holds both vehicles and fleet cards, with the same vehicle and card on many rows;
 *  the first row for each is the one that counts, as in the original import (dbf/import.ts). A
 *  number already on file — however Petbill spaced it, or merged into another on the Vehicles
 *  screen — is matched rather than added again, and takes Petbill's owner. */
function refreshVehicles(dir: string): { vehicles: MasterChange; cards: MasterChange } {
  const vehicles = change("Vehicles");
  const cards = change("Fleet cards");
  const seenVehicles = new Set<string>();
  const seenCards = new Set<string>();
  for (const row of readDbfRows(path.join(dir, "VEH_DET.DBF"))) {
    const raw = str(row, "VEH_NO");
    if (!vehicleKey(raw)) {
      vehicles.skipped++;
      continue;
    }
    if (seenVehicles.has(vehicleKey(raw))) continue;
    seenVehicles.add(vehicleKey(raw));
    const customer = str(row, "CUST_CODE") || null;
    const owner = customer && customersRepo.get(customer) ? customer : null;
    const onFile = vehiclesRepo.resolve(raw);
    let vehicleNo: string;
    if (!onFile) {
      vehicleNo = vehiclesRepo.create({ vehicle_no: vehicleKey(raw), customer_code: owner, fleet_card: null }).vehicle_no;
      vehicles.added++;
    } else {
      vehicleNo = onFile.vehicle_no;
      if (owner && onFile.customer_code !== owner) {
        vehiclesRepo.setOwner(vehicleNo, owner);
        vehicles.updated++;
      } else vehicles.unchanged++;
    }

    const card = str(row, "FLEETCARD") || null;
    if (!card || seenCards.has(card)) continue;
    seenCards.add(card);
    const existingCard = db.prepare("SELECT customer_code, vehicle_no FROM fleet_cards WHERE card_no = ?").get(card) as
      | { customer_code: string | null; vehicle_no: string | null }
      | undefined;
    if (!existingCard) {
      db.prepare("INSERT INTO fleet_cards (card_no, customer_code, vehicle_no) VALUES (?, ?, ?)").run(card, owner, vehicleNo);
      cards.added++;
    } else if (existingCard.customer_code !== owner || existingCard.vehicle_no !== vehicleNo) {
      db.prepare("UPDATE fleet_cards SET customer_code = ?, vehicle_no = ? WHERE card_no = ?").run(owner, vehicleNo, card);
      cards.updated++;
    } else cards.unchanged++;
    db.prepare("UPDATE vehicles SET fleet_card = ? WHERE vehicle_no = ? AND fleet_card IS NULL").run(card, vehicleNo);
  }
  return { vehicles, cards };
}

/** HEADINGS.DBF + SETTINGS.DBF's GSTNO: the station's name, address and GST number. The payment QR
 *  code is PetroPro's own and is kept. */
function refreshTenant(dir: string): MasterChange {
  const c = change("Station details");
  const headings = path.join(dir, "HEADINGS.DBF");
  if (!fs.existsSync(headings)) {
    c.skipped++;
    return c;
  }
  const first = readDbfRows(headings).next().value as DbfRow | undefined;
  const name = first ? str(first, "CNAME") : "";
  if (!first || !name) {
    c.skipped++;
    return c;
  }
  let gstNo = "";
  const settings = path.join(dir, "SETTINGS.DBF");
  if (fs.existsSync(settings)) {
    for (const row of readDbfRows(settings)) {
      if (str(row, "KEY") === "GSTNO") gstNo = str(row, "VALUE");
    }
  }
  const current = tenantsRepo.get();
  tenantsRepo.update({
    name,
    address_line1: str(first, "ADDR1") || null,
    address_line2: str(first, "ADDR2") || null,
    tagline: str(first, "ADDLINE") || null,
    gst_no: gstNo || current.gst_no,
    payment_qr_code: current.payment_qr_code,
  });
  c.updated++;
  return c;
}

/**
 * USERTAB.DBF: each user signs in with their Petbill password (stored as a bcrypt hash, as any
 * PetroPro password is) and gets the Operator role, to be adjusted on the Users screen. Two
 * exceptions keep the station from being locked out: the person running the refresh keeps their
 * role, and Super Admins keep theirs when demoting them would leave no active Super Admin.
 */
function refreshUsers(dir: string, runnerId: string, report: RefreshReport): void {
  const rows = [...readDbfRows(path.join(dir, "USERTAB.DBF"))].filter((r) => str(r, "USER_ID"));
  const ids = new Set(rows.map((r) => str(r, "USER_ID")));
  const activeSuperAdmins = (db.prepare("SELECT user_id FROM users WHERE role = 'super_admin' AND active = 1").all() as {
    user_id: string;
  }[]).map((u) => u.user_id);
  const othersRemain = activeSuperAdmins.some((id) => !ids.has(id) || id === runnerId);
  if (!othersRemain && activeSuperAdmins.length > 0) {
    report.user_notes.push(
      "Super Admins in Petbill's user list keep that role, since otherwise no active Super Admin would be left.",
    );
  }

  for (const row of rows) {
    const userId = str(row, "USER_ID");
    const name = str(row, "NAME") || userId;
    const pwd = str(row, "PWD");
    const existing = usersRepo.getById(userId);
    if (!existing) {
      // A blank Petbill password gets an unguessable one; a Super Admin or Owner resets it on Users.
      const hash = hashPassword(pwd || crypto.randomUUID());
      usersRepo.create({ user_id: userId, name, password_hash: hash, role: "operator" });
      report.users.push({ user_id: userId, name, action: "added", role: "operator", password: pwd ? "legacy" : "temporary" });
      continue;
    }
    const keepRole =
      userId === runnerId || (existing.role === "super_admin" && !othersRemain);
    const role = keepRole ? existing.role : "operator";
    if (userId === runnerId && existing.role !== "operator") {
      report.user_notes.push(`${userId} is running this refresh, so keeps the ${existing.role} role.`);
    }
    db.prepare("UPDATE users SET name = ?, role = ?, active = 1, billing_only = CASE WHEN ? = 'operator' THEN billing_only ELSE 0 END WHERE user_id = ?").run(
      name,
      role,
      role,
      userId,
    );
    if (pwd) usersRepo.setPasswordHash(userId, hashPassword(pwd));
    report.users.push({ user_id: userId, name, action: "updated", role, password: pwd ? "legacy" : "unchanged" });
  }
}

// ---------- clearing the period ----------

/** Deletes PetroPro's transactions dated `from` onward, and what hangs off those bills: their
 *  lines, mileage, print jobs, WhatsApp log entries and the attendant fuel entries settled into
 *  them. Quantities those bills served off purchase orders go back on the orders. */
function clearPeriod(from: string): TableCounts & { pending_transactions: number } {
  const removed = { ...countsFrom(from), pending_transactions: 0 };
  db.exec("DROP TABLE IF EXISTS temp.refresh_bills");
  db.prepare("CREATE TEMP TABLE refresh_bills AS SELECT bill_no FROM bills WHERE date(bill_date) >= ?").run(from);
  const inPeriod = "IN (SELECT bill_no FROM temp.refresh_bills)";

  const served = db
    .prepare(`SELECT order_line_id AS id, SUM(qty) AS qty FROM bill_lines WHERE order_line_id IS NOT NULL AND bill_no ${inPeriod} GROUP BY 1`)
    .all() as { id: number; qty: number }[];
  const orders = new Set<number>();
  for (const line of served) {
    db.prepare("UPDATE order_lines SET qty_served = MAX(0, qty_served - ?) WHERE id = ?").run(line.qty, line.id);
    const order = db.prepare("SELECT order_no FROM order_lines WHERE id = ?").get(line.id) as { order_no: number } | undefined;
    if (order) orders.add(order.order_no);
  }
  for (const orderNo of orders) {
    const lines = db.prepare("SELECT qty_ordered, qty_served FROM order_lines WHERE order_no = ?").all(orderNo) as {
      qty_ordered: number;
      qty_served: number;
    }[];
    const status = lines.every((l) => l.qty_served >= l.qty_ordered - 1e-9)
      ? "completed"
      : lines.every((l) => l.qty_served <= 1e-9)
        ? "open"
        : "partially_served";
    db.prepare("UPDATE orders SET status = ? WHERE order_no = ? AND status <> 'cancelled'").run(status, orderNo);
  }

  db.exec(`DELETE FROM mileage_log WHERE bill_no ${inPeriod}`);
  db.exec(`DELETE FROM communication_log WHERE bill_no ${inPeriod}`);
  db.exec(`DELETE FROM print_jobs WHERE bill_no ${inPeriod}`);
  removed.pending_transactions = Number(db.prepare(`DELETE FROM pending_transactions WHERE bill_no ${inPeriod}`).run().changes);
  db.exec(`DELETE FROM bill_lines WHERE bill_no ${inPeriod}`);
  db.exec(`DELETE FROM bills WHERE bill_no ${inPeriod}`);
  db.exec("DROP TABLE temp.refresh_bills");

  db.prepare("DELETE FROM stock_daybook WHERE sdate >= ?").run(from);
  // The counters of the years being replaced start again from the bills imported into them.
  billNumbersRepo.resetFrom(finYearOf(from));
  db.prepare("DELETE FROM purchases WHERE date(pur_date) >= ?").run(from);
  db.prepare("DELETE FROM receipts WHERE date(rec_date) >= ?").run(from);
  return removed;
}

/** Petbill's stock for its current bill date — the day it still has open. The per-file importer
 *  leaves those rows out (an imported row is a closed one, and that would stop billing), so they're
 *  added here as open rows: the day shows Petbill's sales so far, PetroPro's own bills add to them,
 *  and Close Day closes it as usual. */
function importOpenDayStock(dir: string, day: string): number {
  const file = `${MONTHS[Number(day.slice(5, 7)) - 1]}STK${day.slice(2, 4)}.DBF`;
  const filePath = path.join(dir, file);
  if (!fs.existsSync(filePath)) return 0;
  const insert = db.prepare(
    `INSERT OR IGNORE INTO stock_daybook (item_code, sdate, opening, receipts, damaged, sales, closing, balance, closed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
  );
  let added = 0;
  for (const row of readDbfRows(filePath)) {
    const item = str(row, "ICODE");
    if (str(row, "SDATE") !== day || !itemsRepo.get(item)) continue;
    const figures = ["OSTOCK", "RECEIPTS", "DAMAGED", "SALES", "CSTOCK", "BALANCE"];
    if (figures.some((k) => typeof row[k] === "number" && !Number.isFinite(row[k] as number))) continue;
    added += Number(
      insert.run(item, day, num(row, "OSTOCK"), num(row, "RECEIPTS"), num(row, "DAMAGED"), num(row, "SALES"), num(row, "CSTOCK"), num(row, "BALANCE"))
        .changes,
    );
  }
  return added;
}

/** Carries Petbill's bill-number counters (BILLNO.DBF: the last number of each type, C and R)
 *  into PetroPro for Petbill's current financial year, so the next bill continues Petbill's
 *  numbering even if some of Petbill's bills couldn't be imported. */
function continueBillNumbers(dir: string, day: string): RefreshReport["next_bill_numbers"] {
  const finYear = finYearOf(day);
  const file = path.join(dir, "BILLNO.DBF");
  if (fs.existsSync(file)) {
    for (const row of readDbfRows(file)) {
      const type = str(row, "TYPE").toUpperCase();
      if (type === "C" || type === "R") billNumbersRepo.raiseTo(finYear, type, num(row, "BILLNO"));
    }
  }
  return { fin_year: finYear, cash: billNumbersRepo.last(finYear, "C") + 1, credit: billNumbersRepo.last(finYear, "R") + 1 };
}

// ---------- the run ----------

export interface RefreshOptions {
  session: string;
  from: string;
  userId: string;
  commit: boolean;
}

export function runLegacyRefresh({ session, from, userId, commit }: RefreshOptions): RefreshReport {
  const dir = stagingDir(session);
  if (!fs.existsSync(dir)) throw new LegacyRefreshError("No files uploaded for this refresh");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new LegacyRefreshError("Choose the date to refresh from");
  const staged = new Set(fs.readdirSync(dir));
  const missingMasters = REQUIRED_MASTERS.filter((f) => !staged.has(f));
  if (missingMasters.length > 0) throw new LegacyRefreshError(`The folder is missing ${missingMasters.join(", ")}`);

  const to = petbillBusinessDate(dir);
  if (from > to) throw new LegacyRefreshError(`Petbill's business date is ${to}, before ${from}`);
  // Petbill can be a day ahead (its day closed tonight); further means the PC's date is wrong.
  const latest = (db.prepare("SELECT date(?, '+1 day') AS d").get(businessToday()) as { d: string }).d;
  if (to > latest) {
    throw new LegacyRefreshError(`Petbill's business date (${to}) is in the future. Check the date on the Petbill computer.`);
  }

  const report: RefreshReport = {
    from,
    to,
    committed: false,
    backup: null,
    business_date: to,
    open_day_stock: 0,
    next_bill_numbers: { fin_year: finYearOf(to), cash: 0, credit: 0 },
    missing_files: expectedFiles(from, to).filter((f) => !staged.has(f)),
    removed: { bills: 0, bill_lines: 0, stock_days: 0, purchases: 0, receipts: 0, mileage: 0, pending_transactions: 0 },
    masters: [],
    users: [],
    user_notes: [],
    files: [],
    after: { bills: 0, bill_lines: 0, stock_days: 0, purchases: 0, receipts: 0, mileage: 0 },
  };
  // A month whose bills or stock aren't in the folder would be cleared and left empty.
  const missingMonths = report.missing_files.filter((f) => !f.startsWith("MAGE"));
  if (commit && missingMonths.length > 0) {
    throw new LegacyRefreshError(`The folder is missing ${missingMonths.join(", ")}, so those months would be left empty`);
  }

  const transactionFiles = [...staged]
    .map((name) => ({ name, period: parseLegacyFilename(name) }))
    .filter((f): f is { name: string; period: LegacyFilePeriod } => f.period !== null && overlaps(f.period, from, to))
    .sort((a, b) => KIND_ORDER[a.period.kind] - KIND_ORDER[b.period.kind] || a.period.from.localeCompare(b.period.from));

  if (commit) report.backup = createBackup().filename;

  db.exec("BEGIN");
  try {
    report.masters.push(refreshGroups(dir), refreshItems(dir), refreshCustomers(dir));
    const { vehicles, cards } = refreshVehicles(dir);
    report.masters.push(vehicles, cards, refreshTenant(dir));
    refreshUsers(dir, userId, report);

    report.removed = clearPeriod(from);
    // PetroPro's billing date becomes Petbill's current bill date (DATESTAT.DBF), the day Petbill
    // still has open, so billing carries on exactly where Petbill left off. That day's stock stays
    // open: the importer leaves out stock rows on or after the billing date.
    db.prepare("UPDATE business_date SET running_date = ? WHERE id = 1").run(to);

    for (const file of transactionFiles) {
      const { report: fileReport, apply } = analyze(file.name, fs.readFileSync(path.join(dir, file.name)));
      if (fileReport.blocked) throw new LegacyRefreshError(`${file.name}: ${fileReport.blocked}`);
      apply();
      report.files.push({
        filename: file.name,
        kind: fileReport.kind,
        period: fileReport.period,
        rows: fileReport.rows,
        imported: fileReport.to_import,
        lines: fileReport.to_import_lines,
        amount: fileReport.to_import_amount,
        skipped: fileReport.skipped,
        notes: fileReport.notes,
      });
    }
    report.open_day_stock = importOpenDayStock(dir, to);
    report.next_bill_numbers = continueBillNumbers(dir, to);
    report.after = countsFrom(from);

    if (commit) {
      auditLogsRepo.record({
        user_id: userId,
        action: "legacy_refresh",
        entity_type: "legacy_folder",
        details: {
          from,
          to,
          backup: report.backup,
          removed: report.removed,
          after: report.after,
          masters: report.masters,
          users: report.users.map((u) => ({ user_id: u.user_id, action: u.action, role: u.role })),
        },
      });
      db.exec("COMMIT");
      report.committed = true;
    } else {
      db.exec("ROLLBACK");
    }
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return report;
}

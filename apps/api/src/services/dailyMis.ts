import { db } from "../db/client.js";
import { businessDateRepo } from "../repositories/businessDate.js";
import { pumpReadingsRepo, readingShiftsRepo, type PumpReading, type ReadingShift } from "../repositories/pumpReadings.js";
import { dipReadingsRepo, tanksRepo } from "../repositories/tanks.js";
import { stockRepo } from "../repositories/stock.js";
import { itemsRepo } from "../repositories/items.js";
import { createWalkInBill } from "./billing.js";
import { ReadingError } from "./pumpReadings.js";

/**
 * The Daily MIS: one date (and optionally one reading shift) at the counter. Pump meters against
 * bills, tank dips against book stock, and the day's sales, receipts and purchases. The figures
 * all come from the tables the rest of PetroPro writes; nothing here is stored except the bills
 * Auto Cash Sale makes.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

function minutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

/** Whether every shift has a start time, so bills can be put in shifts by their time. */
export function shiftsHaveTimes(shifts: ReadingShift[]): boolean {
  return shifts.length > 0 && shifts.every((s) => s.start_time);
}

/**
 * The shift a bill made at this station time ('HH:MM' or 'HH:MM:SS') falls in: the shift with the
 * latest start at or before it, or, before the earliest start, the last one to start (a shift that
 * runs past midnight). Null when the shifts have no times.
 */
export function shiftAt(time: string, shifts: ReadingShift[]): string | null {
  if (!shiftsHaveTimes(shifts)) return null;
  const t = minutes(time);
  const byStart = [...shifts].sort((a, b) => minutes(a.start_time as string) - minutes(b.start_time as string));
  const started = byStart.filter((s) => minutes(s.start_time as string) <= t);
  return (started.at(-1) ?? byStart.at(-1))!.name;
}

interface BilledLine {
  bill_no: number;
  payment_type: string;
  shift: string | null;
  item_code: string;
  qty: number;
  amount: number;
}

/** Every line of the date's live bills, each with the reading shift it belongs to: the shift Auto
 *  Cash Sale made it for, else the shift its station time falls in. */
function billedLines(date: string, shifts: ReadingShift[]): BilledLine[] {
  const rows = db
    .prepare(
      `SELECT b.bill_no, b.payment_type, b.reading_shift, COALESCE(b.local_time, substr(b.bill_date, 12, 8)) AS t,
              bl.item_code, bl.qty, bl.amount
         FROM bills b JOIN bill_lines bl ON bl.bill_no = b.bill_no
        WHERE b.status != 'cancelled' AND date(b.bill_date) = ?`,
    )
    .all(date) as { bill_no: number; payment_type: string; reading_shift: string | null; t: string | null; item_code: string; qty: number; amount: number }[];
  return rows.map((r) => ({
    bill_no: r.bill_no,
    payment_type: r.payment_type,
    shift: r.reading_shift ?? (r.t && /^\d{2}:\d{2}/.test(r.t) ? shiftAt(r.t, shifts) : null),
    item_code: r.item_code,
    qty: r.qty,
    amount: r.amount,
  }));
}

export interface MisMeterRow {
  nozzle_id: number;
  pump_code: string;
  pump_name: string;
  nozzle_no: string;
  item_code: string;
  item_name: string;
  /** The reading shown (one shift), or null for a whole day or a nozzle not read. */
  reading_id: number | null;
  readings: number;
  opening: number | null;
  closing: number | null;
  testing: number;
  litres: number;
  rate: number | null;
  amount: number;
  has_photo: boolean;
  entered_by_name: string | null;
}

export interface MisFuelRow {
  item_code: string;
  item_name: string;
  rate: number;
  meter_litres: number;
  meter_amount: number;
  billed_litres: number | null;
  billed_amount: number | null;
  unbilled_litres: number | null;
  unbilled_amount: number | null;
}

function meterRows(date: string, shift: string | null, shiftOrder: string[]): MisMeterRow[] {
  const readings = pumpReadingsRepo
    .listForDate(date)
    .filter((r) => r.status === "active" && (shift === null || r.shift === shift));
  const nozzles = db
    .prepare(
      `SELECT n.id, n.pump_code, p.name AS pump_name, n.nozzle_no, n.item_code, i.name AS item_name, n.active, p.active AS pump_active
         FROM pump_nozzles n JOIN pumps p ON p.code = n.pump_code JOIN items i ON i.code = n.item_code
        ORDER BY n.pump_code, n.nozzle_no`,
    )
    .all() as { id: number; pump_code: string; pump_name: string; nozzle_no: string; item_code: string; item_name: string; active: number; pump_active: number }[];
  const rank = (s: string) => shiftOrder.indexOf(s);
  return nozzles
    .map((n): MisMeterRow | null => {
      const own = readings.filter((r) => r.nozzle_id === n.id).sort((a, b) => rank(a.shift) - rank(b.shift) || a.id - b.id);
      if (own.length === 0 && (n.active !== 1 || n.pump_active !== 1)) return null;
      const first: PumpReading | undefined = own[0];
      const last: PumpReading | undefined = own.at(-1);
      const litres = round2(own.reduce((s, r) => s + r.litres, 0));
      return {
        nozzle_id: n.id,
        pump_code: n.pump_code,
        pump_name: n.pump_name,
        nozzle_no: n.nozzle_no,
        item_code: last?.item_code ?? n.item_code,
        item_name: last?.item_name ?? n.item_name,
        reading_id: own.length === 1 && shift !== null ? own[0].id : null,
        readings: own.length,
        opening: first?.opening_reading ?? null,
        closing: last?.closing_reading ?? null,
        testing: round2(own.reduce((s, r) => s + r.testing_litres, 0)),
        litres,
        rate: own.length === 1 ? own[0].rate : own.length > 1 ? round2(own.reduce((s, r) => s + r.amount, 0) / (litres || 1)) : null,
        amount: round2(own.reduce((s, r) => s + r.amount, 0)),
        has_photo: own.length === 1 && shift !== null,
        entered_by_name: own.length === 1 ? own[0].entered_by_name ?? own[0].entered_by : null,
      };
    })
    .filter((r): r is MisMeterRow => r !== null);
}

/** Meter against bills per fuel. billed is null when a shift was chosen but bills can't be split. */
function fuelRows(meter: MisMeterRow[], billed: BilledLine[] | null): MisFuelRow[] {
  const fuels = new Map<string, string>();
  for (const r of meter) fuels.set(r.item_code, r.item_name);
  return [...fuels].map(([code, name]) => {
    const own = meter.filter((r) => r.item_code === code);
    const meterLitres = round2(own.reduce((s, r) => s + r.litres, 0));
    const meterAmount = round2(own.reduce((s, r) => s + r.amount, 0));
    const lines = billed?.filter((l) => l.item_code === code) ?? null;
    const billedLitres = lines ? round2(lines.reduce((s, l) => s + l.qty, 0)) : null;
    const billedAmount = lines ? round2(lines.reduce((s, l) => s + l.amount, 0)) : null;
    return {
      item_code: code,
      item_name: name,
      rate: itemsRepo.get(code)?.price_retail ?? 0,
      meter_litres: meterLitres,
      meter_amount: meterAmount,
      billed_litres: billedLitres,
      billed_amount: billedAmount,
      unbilled_litres: billedLitres === null ? null : round2(meterLitres - billedLitres),
      unbilled_amount: billedAmount === null ? null : round2(meterAmount - billedAmount),
    };
  });
}

function missingFor(date: string, shift: string | null, shifts: string[]) {
  return pumpReadingsRepo.missing(date, shift === null ? shifts : [shift]);
}

/** What Auto Cash Sale would bill: per shift (or the whole day), each fuel the meters show more of
 *  than was billed, once every nozzle has its reading for that shift. */
function autoCashPlan(date: string, shift: string | null, shifts: ReadingShift[]) {
  const names = shifts.map((s) => s.name);
  const timed = shiftsHaveTimes(shifts);
  const targets: (string | null)[] = shift !== null ? [shift] : timed ? names : [null];
  const lines = billedLines(date, shifts);
  return targets.map((target) => {
    const meter = meterRows(date, target, names);
    const billed = target === null ? lines : lines.filter((l) => l.shift === target);
    const fuels = fuelRows(meter, billed)
      .filter((f) => (f.unbilled_litres ?? 0) > 0.005)
      .map((f) => ({
        item_code: f.item_code,
        item_name: f.item_name,
        litres: f.unbilled_litres as number,
        rate: f.rate,
        amount: round2((f.unbilled_litres as number) * f.rate),
      }));
    const unread = missingFor(date, target, names).reduce((n, m) => n + m.nozzles.length, 0);
    return { shift: target, unread, fuels };
  });
}

export function dailyMis(date: string, shift: string | null) {
  const shifts = readingShiftsRepo.listWithTimes();
  const names = shifts.map((s) => s.name);
  if (shift !== null && !names.includes(shift)) throw new ReadingError("Unknown shift");
  const timed = shiftsHaveTimes(shifts);
  const runningDate = businessDateRepo.get();

  const allLines = billedLines(date, shifts);
  const lines = shift === null ? allLines : timed ? allLines.filter((l) => l.shift === shift) : null;

  const meter = meterRows(date, shift, names);
  const fuels = fuelRows(meter, lines);
  const fuelCodes = new Set(fuels.map((f) => f.item_code));
  const meterAmount = round2(fuels.reduce((s, f) => s + f.meter_amount, 0));
  const billedAmount = lines ? round2(fuels.reduce((s, f) => s + (f.billed_amount ?? 0), 0)) : null;

  // Dips: the chosen shift's, or each tank's last of the day.
  const dips = dipReadingsRepo.listForDate(date).filter((d) => d.status === "active");
  const rank = (s: string) => names.indexOf(s);
  const tankRows = tanksRepo
    .list()
    .filter((t) => t.active === 1 || dips.some((d) => d.tank_code === t.code))
    .map((t) => {
      const own = dips.filter((d) => d.tank_code === t.code && (shift === null || d.shift === shift));
      own.sort((a, b) => rank(a.shift) - rank(b.shift) || a.id - b.id);
      const dip = own.at(-1);
      return {
        tank_code: t.code,
        tank_name: t.name,
        item_code: t.item_code,
        item_name: t.item_name,
        capacity_litres: t.capacity_litres,
        reading_id: dip?.id ?? null,
        shift: dip?.shift ?? null,
        dip_cm: dip?.dip_cm ?? null,
        litres: dip?.litres ?? null,
        has_photo: dip?.has_photo ?? false,
        entered_by_name: dip ? dip.entered_by_name ?? dip.entered_by : null,
        ullage: dip && t.capacity_litres !== null ? round2(t.capacity_litres - dip.litres) : null,
      };
    });

  // Stock: book against dip for every fuel with a nozzle or a tank.
  const tankItems = new Set(tanksRepo.list().map((t) => t.item_code));
  const dipStock = dipReadingsRepo.stockByItemDate(date, date, names);
  const stock = stockRepo
    .listByDate(date)
    .filter((r) => fuelCodes.has(r.item_code) || tankItems.has(r.item_code))
    .map((r) => {
      const dip = dipStock.get(`${r.item_code}|${date}`) ?? null;
      return {
        item_code: r.item_code,
        item_name: itemsRepo.get(r.item_code)?.name ?? r.item_code,
        opening: r.opening,
        receipts: r.receipts,
        sales: r.sales,
        book_closing: r.closing,
        dip_stock: dip,
        variance: dip === null ? null : round2(dip - r.closing),
      };
    });

  // Sales: every item, and by payment type, for the shift or the day.
  const salesByItem = new Map<string, { qty: number; amount: number; bills: Set<number> }>();
  const salesByPayment = new Map<string, { amount: number; bills: Set<number> }>();
  for (const l of lines ?? []) {
    const item = salesByItem.get(l.item_code) ?? { qty: 0, amount: 0, bills: new Set<number>() };
    item.qty += l.qty;
    item.amount += l.amount;
    item.bills.add(l.bill_no);
    salesByItem.set(l.item_code, item);
    const pay = salesByPayment.get(l.payment_type) ?? { amount: 0, bills: new Set<number>() };
    pay.amount += l.amount;
    pay.bills.add(l.bill_no);
    salesByPayment.set(l.payment_type, pay);
  }

  const receipts = db
    .prepare(
      `SELECT r.rec_no, r.rec_date, r.customer_code, c.name AS customer_name, r.mode, r.cheque_no, r.bank_name, r.amount
         FROM receipts r LEFT JOIN customers c ON c.code = r.customer_code
        WHERE date(r.rec_date) = ? ORDER BY r.rec_no`,
    )
    .all(date) as { rec_no: number; rec_date: string; customer_code: string; customer_name: string | null; mode: string; cheque_no: string | null; bank_name: string | null; amount: number }[];

  const purchases = db
    .prepare(
      `SELECT p.id, p.pur_date, p.item_code, i.name AS item_name, p.qty, p.value, p.invoice_no
         FROM purchases p JOIN items i ON i.code = p.item_code
        WHERE date(p.pur_date) = ? ORDER BY p.id`,
    )
    .all(date) as { id: number; pur_date: string; item_code: string; item_name: string; qty: number; value: number; invoice_no: string | null }[];

  const autoCash = db
    .prepare(
      `SELECT a.bill_no, b.bill_number, a.shift, a.item_code, i.name AS item_name, a.litres, b.grand_total AS amount,
              b.status, a.created_by, a.created_at
         FROM auto_cash_sales a JOIN bills b ON b.bill_no = a.bill_no JOIN items i ON i.code = a.item_code
        WHERE a.business_date = ? ORDER BY a.bill_no`,
    )
    .all(date);

  const canAutoCash = date === runningDate && !stockRepo.isDateClosed(date) && (shift === null || timed);

  return {
    business_date: date,
    running_date: runningDate,
    shift,
    shifts,
    shift_times_set: timed,
    totals: {
      meter_litres: round2(fuels.reduce((s, f) => s + f.meter_litres, 0)),
      meter_amount: meterAmount,
      billed_amount: billedAmount,
      difference: billedAmount === null ? null : round2(meterAmount - billedAmount),
    },
    meter,
    fuels,
    missing: missingFor(date, shift, names),
    tanks: tankRows,
    stock,
    sales: {
      available: lines !== null,
      items: [...salesByItem].map(([code, s]) => ({
        item_code: code,
        item_name: itemsRepo.get(code)?.name ?? code,
        qty: round2(s.qty),
        amount: round2(s.amount),
        bills: s.bills.size,
      })).sort((a, b) => b.amount - a.amount),
      payments: [...salesByPayment].map(([type, s]) => ({ payment_type: type, amount: round2(s.amount), bills: s.bills.size })),
    },
    receipts,
    purchases,
    auto_cash_sales: autoCash,
    auto_cash: { allowed: canAutoCash, plan: canAutoCash ? autoCashPlan(date, shift, shifts) : [] },
  };
}

/**
 * Auto Cash Sale: a cash bill per fuel for the litres the meters show but no bill covers, for one
 * shift or the whole day (each shift in turn when the shifts have times). Only on the running
 * business date, and only for a shift whose nozzles have all been read, so a missing reading can't
 * turn into a short bill. Each bill is an ordinary cash bill and can be cancelled like one.
 */
export function runAutoCashSale(date: string, shift: string | null, userId: string) {
  const shifts = readingShiftsRepo.listWithTimes();
  if (shift !== null && !shifts.some((s) => s.name === shift)) throw new ReadingError("Unknown shift");
  if (date !== businessDateRepo.get()) {
    throw new ReadingError(`Auto Cash Sale works on the running business date (${businessDateRepo.get()}) only`);
  }
  if (stockRepo.isDateClosed(date)) throw new ReadingError(`${date} is closed`);
  if (shift !== null && !shiftsHaveTimes(shifts)) {
    throw new ReadingError("Set a start time for every reading shift in Settings to bill one shift. Or choose the whole day.");
  }

  const plan = autoCashPlan(date, shift, shifts);
  const unread = plan.filter((p) => p.unread > 0 && p.fuels.length > 0);
  if (unread.length > 0) {
    throw new ReadingError(
      `Not every nozzle has been read for ${unread.map((p) => p.shift ?? "the day").join(", ")}. Take the missing readings first.`,
    );
  }
  const work = plan.flatMap((p) => p.fuels.map((f) => ({ shift: p.shift, ...f })));
  if (work.length === 0) throw new ReadingError("Nothing to bill: the bills already cover what the meters show");

  const made = [];
  for (const w of work) {
    const { bill } = createWalkInBill({ cashierId: userId, paymentType: "cash", lines: [{ item_code: w.item_code, qty: w.litres }] });
    db.prepare("UPDATE bills SET reading_shift = ? WHERE bill_no = ?").run(w.shift, bill.bill_no);
    db.prepare(
      "INSERT INTO auto_cash_sales (bill_no, business_date, shift, item_code, litres, created_by) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(bill.bill_no, date, w.shift, w.item_code, w.litres, userId);
    made.push({ bill_no: bill.bill_no, bill_number: bill.bill_number ?? null, shift: w.shift, item_code: w.item_code, litres: w.litres, amount: bill.grand_total });
  }
  return made;
}

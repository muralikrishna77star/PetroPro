import { db } from "../db/client.js";

/**
 * The bill number printed on a bill, as Petbill kept it (BILLNO.DBF): a counter per financial
 * year and series, starting again at 1 every 1 April. bills.bill_no stays PetroPro's internal id
 * (links, QR codes, print jobs); bills.bill_number is what people see.
 *
 * - "by_type" (the default, as in Petbill): Credit bills in series R, every other payment type
 *   (cash, UPI, card) in series C — so Cash #1024 and Credit #1024 can both exist.
 * - "single": every bill in one series, S.
 *
 * Imported Petbill bills keep their own number and type (C, R, or K for kerosene), so the counters
 * carry on from Petbill. Bills PetroPro made before this existed keep their old number in series P,
 * which no counter continues from.
 */
export type BillNumberingMode = "by_type" | "single";
export type BillSeries = "C" | "R" | "S";

const MODE_KEY = "BILL_NUMBERING";

export function finYearOf(date: string): string {
  const year = Number(date.slice(0, 4));
  const start = Number(date.slice(5, 7)) >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** The number printed on a bill: its own bill number, or the internal id on a bill without one. */
export function printedBillNo(bill: { bill_no: number; bill_number?: number | null }): number {
  return bill.bill_number ?? bill.bill_no;
}

/** "Cash" / "Credit" for a bill of a typed series, so a repeated number still reads unambiguously. */
export function seriesName(series: string | null | undefined): string | null {
  if (series === "C") return "Cash";
  if (series === "R") return "Credit";
  if (series === "K") return "Kerosene";
  return null;
}

export function seriesFor(mode: BillNumberingMode, paymentType: string): BillSeries {
  if (mode === "single") return "S";
  return paymentType === "credit" ? "R" : "C";
}

/** The series whose numbers a new counter must start above. A bill number never repeats one
 *  already printed in the same series that year, nor one from the single series if the setting
 *  was switched part-way through the year (and the single series starts above both types). */
const SEED_FROM: Record<BillSeries, BillSeries[]> = { C: ["C", "S"], R: ["R", "S"], S: ["C", "R", "S"] };

function highestUsed(finYear: string, series: BillSeries): number {
  const seeds = SEED_FROM[series];
  const row = db
    .prepare(
      `SELECT MAX(bill_number) AS n FROM bills WHERE fin_year = ? AND bill_series IN (${seeds.map(() => "?").join(",")})`,
    )
    .get(finYear, ...seeds) as { n: number | null };
  return row.n ?? 0;
}

export const billNumbersRepo = {
  getMode(): BillNumberingMode {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(MODE_KEY) as { value: string } | undefined;
    return row?.value === "single" ? "single" : "by_type";
  },

  setMode(mode: BillNumberingMode): BillNumberingMode {
    if (mode !== "by_type" && mode !== "single") throw new Error('Bill numbering must be "by_type" or "single"');
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
      MODE_KEY,
      mode,
    );
    return mode;
  },

  /** The last number a series has given out this financial year (0 if none). */
  last(finYear: string, series: BillSeries): number {
    const row = db.prepare("SELECT last_no FROM bill_number_counters WHERE fin_year = ? AND series = ?").get(finYear, series) as
      | { last_no: number }
      | undefined;
    return Math.max(row?.last_no ?? 0, highestUsed(finYear, series));
  },

  /** Takes the next number in a series. Call inside the transaction that inserts the bill. */
  take(finYear: string, series: BillSeries): number {
    const next = billNumbersRepo.last(finYear, series) + 1;
    db.prepare(
      `INSERT INTO bill_number_counters (fin_year, series, last_no) VALUES (?, ?, ?)
       ON CONFLICT(fin_year, series) DO UPDATE SET last_no = excluded.last_no`,
    ).run(finYear, series, next);
    return next;
  },

  /** Moves a counter up to at least `lastNo` — Petbill's own counters (BILLNO.DBF) on a refresh,
   *  which can be ahead of the bills imported if some couldn't be. Never moves one down. */
  raiseTo(finYear: string, series: BillSeries, lastNo: number): void {
    if (!(lastNo > billNumbersRepo.last(finYear, series))) return;
    db.prepare(
      `INSERT INTO bill_number_counters (fin_year, series, last_no) VALUES (?, ?, ?)
       ON CONFLICT(fin_year, series) DO UPDATE SET last_no = excluded.last_no`,
    ).run(finYear, series, lastNo);
  },

  /** Forgets the counters of `fromFinYear` onward, so they start again from the bills there —
   *  after a refresh has replaced those bills. */
  resetFrom(fromFinYear: string): void {
    db.prepare("DELETE FROM bill_number_counters WHERE fin_year >= ?").run(fromFinYear);
  },

  /** What the Settings screen shows: the next number of each series this financial year. */
  nextNumbers(today: string): { fin_year: string; mode: BillNumberingMode; next: Record<BillSeries, number> } {
    const finYear = finYearOf(today);
    return {
      fin_year: finYear,
      mode: billNumbersRepo.getMode(),
      next: {
        C: billNumbersRepo.last(finYear, "C") + 1,
        R: billNumbersRepo.last(finYear, "R") + 1,
        S: billNumbersRepo.last(finYear, "S") + 1,
      },
    };
  },
};

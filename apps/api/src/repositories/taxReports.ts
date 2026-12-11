import { db } from "../db/client.js";
import type {
  SaleType,
  TaxBillLineRow,
  TaxFigures,
  TaxItemRow,
  TaxPeriodRow,
  TaxRateFilter,
} from "@petropro/shared-types";
import { saleTypeClause } from "./saleTypes.js";

/**
 * Petbill's "Tax Reports" menu, rebuilt from what survives of it. Petbill.exe's project file
 * (PETBILL.PJT) still holds the compiled REP_DVS / REP_DVS1 / ITEMREPV / REP_MVS / REP_YVR
 * programs, and the DWVS / DWVS1 / IWR11V / MWVS / YVS report forms give their columns:
 *
 *  - Day Tax Report, Type 1 and 2 (REP_DVS, REP_DVS1): one date's taxed bill lines, bill by bill.
 *  - Daily ItemWise VAT Report (ITEMREPV): one date's sales per item, under its group.
 *  - Periodic Tax Summary (REP_MVS): a line per day between two dates.
 *  - Yearly Tax Summary (REP_YVR): a line per month of a financial year.
 *
 * Every one asks "VAT %": 0 takes all lines with tax (`TAX_AMT > 0`, as the compiled SQL says),
 * any other figure only that rate. Petbill's "Daily GST Report" and "Daywise GST Summary" menu
 * items point at programs that were never written (REP_DGST, REP_GST exist nowhere), and its
 * bill tables never gained the SGST/CGST columns IWGSTREP.PRG expects, so the GST figures here
 * split each line's single tax amount in half: every sale is intra-state, so there's no IGST.
 *
 * Basic (taxable) value is the line amount less its tax, so basic + tax = amount on every row.
 * Petbill printed QTY × RATEBTX instead, which can differ from that by a paisa or two.
 * Cancelled bills are left out, as Petbill moved them out of the month's bill table.
 */

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** Half the tax each, with SGST taking the odd paisa so the two always add back to the tax. */
export function splitGst(taxAmount: number): { cgst: number; sgst: number } {
  const tax = round2(taxAmount);
  const cgst = round2(tax / 2);
  return { cgst, sgst: round2(tax - cgst) };
}

/** Parses the `rate` query value. `undefined` for anything that isn't a filter. */
export function parseRateFilter(value: string | undefined): TaxRateFilter | undefined {
  if (value === undefined || value === "" || value === "taxable") return "taxable";
  if (value === "all") return "all";
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(value)) return undefined;
  return Number(value);
}

function rateClause(rate: TaxRateFilter): { sql: string; params: number[] } {
  if (rate === "all") return { sql: "", params: [] };
  if (rate === "taxable") return { sql: "AND bl.tax_amount > 0", params: [] };
  if (rate === 0) return { sql: "AND bl.tax_percent = 0", params: [] };
  return { sql: "AND bl.tax_percent = ? AND bl.tax_amount > 0", params: [rate] };
}

interface RawFigures {
  amount: number;
  tax_amount: number;
}

function figures(raw: RawFigures): TaxFigures {
  const total = round2(raw.amount);
  const tax = round2(raw.tax_amount);
  return { taxable_value: round2(total - tax), ...splitGst(tax), tax_amount: tax, total };
}

const LIVE_BILLS = "b.status != 'cancelled' AND date(b.bill_date) BETWEEN ? AND ?";

export const taxReportsRepo = {
  /** Day Tax Report / Daily GST Report: every matching bill line, in bill order. */
  billLines(from: string, to: string, rate: TaxRateFilter, saleType?: SaleType | null): TaxBillLineRow[] {
    const filter = rateClause(rate);
    const sale = saleTypeClause(saleType);
    const rows = db
      .prepare(
        `SELECT b.bill_no, b.bill_number, b.bill_series, b.bill_date, b.payment_type, b.customer_code,
                b.vehicle_no, bl.item_code, COALESCE(i.name, bl.item_code) AS item_name, i.hsn_code,
                bl.qty, bl.rate_pretax, bl.rate, bl.tax_percent, bl.amount, bl.tax_amount
         FROM bill_lines bl
         JOIN bills b ON b.bill_no = bl.bill_no
         LEFT JOIN items i ON i.code = bl.item_code
         WHERE ${LIVE_BILLS} ${filter.sql} ${sale.sql}
         ORDER BY date(b.bill_date), b.bill_number, b.bill_no, bl.id`,
      )
      .all(from, to, ...filter.params, ...sale.params) as unknown as (Omit<TaxBillLineRow, keyof TaxFigures> & RawFigures)[];
    return rows.map(({ amount, tax_amount, ...line }) => ({
      ...line,
      bill_number: line.bill_number ?? null,
      bill_series: line.bill_series ?? null,
      hsn_code: line.hsn_code ?? null,
      ...figures({ amount, tax_amount }),
    }));
  },

  /** Daily ItemWise VAT Report / GST Item Wise Sales Report: one row per item and rate, in group
   *  then item order, so the page can subtotal each group as IWR11V did. */
  items(from: string, to: string, rate: TaxRateFilter, saleType?: SaleType | null): TaxItemRow[] {
    const filter = rateClause(rate);
    const sale = saleTypeClause(saleType);
    const rows = db
      .prepare(
        `SELECT i.group_code, g.name AS group_name, bl.item_code, COALESCE(i.name, bl.item_code) AS item_name,
                i.hsn_code, bl.tax_percent, SUM(bl.qty) AS qty, SUM(bl.amount) AS amount,
                SUM(bl.tax_amount) AS tax_amount
         FROM bill_lines bl
         JOIN bills b ON b.bill_no = bl.bill_no
         LEFT JOIN items i ON i.code = bl.item_code
         LEFT JOIN groups g ON g.code = i.group_code
         WHERE ${LIVE_BILLS} ${filter.sql} ${sale.sql}
         GROUP BY i.group_code, bl.item_code, bl.tax_percent
         ORDER BY i.group_code, bl.item_code, bl.tax_percent`,
      )
      .all(from, to, ...filter.params, ...sale.params) as unknown as (Omit<TaxItemRow, keyof TaxFigures> & RawFigures)[];
    return rows.map(({ amount, tax_amount, ...item }) => ({
      ...item,
      group_code: item.group_code ?? null,
      group_name: item.group_name ?? null,
      hsn_code: item.hsn_code ?? null,
      qty: Math.round(item.qty * 1000) / 1000,
      ...figures({ amount, tax_amount }),
    }));
  },

  /** Periodic Tax Summary / Daywise GST Summary (`day`) and Yearly Tax Summary (`month`). */
  periods(from: string, to: string, period: "day" | "month", rate: TaxRateFilter, saleType?: SaleType | null): TaxPeriodRow[] {
    const filter = rateClause(rate);
    const sale = saleTypeClause(saleType);
    const bucket = period === "day" ? "strftime('%Y-%m-%d', b.bill_date)" : "strftime('%Y-%m', b.bill_date)";
    const rows = db
      .prepare(
        `SELECT ${bucket} AS bucket, COUNT(DISTINCT b.bill_no) AS bill_count,
                SUM(bl.amount) AS amount, SUM(bl.tax_amount) AS tax_amount
         FROM bill_lines bl
         JOIN bills b ON b.bill_no = bl.bill_no
         WHERE ${LIVE_BILLS} ${filter.sql} ${sale.sql}
         GROUP BY bucket
         ORDER BY bucket`,
      )
      .all(from, to, ...filter.params, ...sale.params) as unknown as { bucket: string; bill_count: number; amount: number; tax_amount: number }[];
    return rows.map(({ bucket, bill_count, ...raw }) => ({ bucket, bill_count, ...figures(raw) }));
  },
};

/** Column totals for any list of tax rows. */
export function taxTotals(rows: TaxFigures[]): TaxFigures {
  const sum = (key: keyof TaxFigures) => round2(rows.reduce((s, r) => s + r[key], 0));
  return {
    taxable_value: sum("taxable_value"),
    cgst: sum("cgst"),
    sgst: sum("sgst"),
    tax_amount: sum("tax_amount"),
    total: sum("total"),
  };
}

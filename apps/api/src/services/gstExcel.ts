import ExcelJS from "exceljs";
import type { SaleType, TaxFigures } from "@petropro/shared-types";
import { reportsRepo, type Granularity } from "../repositories/reports.js";
import { taxTotals } from "../repositories/taxReports.js";
import { saleTypeHeading } from "../repositories/saleTypes.js";

const CURRENCY = '"₹"#,##0.00';

/** Fuel lines carry 0%: petrol and diesel are outside GST, so they're labelled for what they are
 *  rather than as a 0% GST rate. */
export function rateLabel(taxPercent: number): string {
  return taxPercent === 0 ? "Non-GST (0%)" : `${taxPercent}%`;
}

export interface ExcelColumn<T> {
  header: string;
  width: number;
  value: (row: T) => string | number | null;
  money?: boolean;
  /** Summed in the totals row — only the TaxFigures columns, so `value` reads those. */
  total?: boolean;
}

/** Every tax report is a heading, a header row, its rows and a bold totals row under the
 *  taxable/CGST/SGST/tax/amount columns, so one builder serves them all. */
export async function buildTaxWorkbook<T extends TaxFigures>(
  sheetName: string,
  title: string,
  columns: ExcelColumn<T>[],
  rows: T[],
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  sheet.addRow([title]).font = { bold: true, size: 13 };
  sheet.addRow([]);
  const header = sheet.addRow(columns.map((c) => c.header));
  header.font = { bold: true };
  columns.forEach((c, i) => {
    sheet.getColumn(i + 1).width = c.width;
    if (c.money) sheet.getColumn(i + 1).numFmt = CURRENCY;
  });
  for (const row of rows) sheet.addRow(columns.map((c) => c.value(row)));

  const totals = taxTotals(rows);
  const totalsRow = sheet.addRow(
    columns.map((c, i) => (c.total ? c.value(totals as T) : i === 0 ? "Total" : null)),
  );
  totalsRow.font = { bold: true };

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

/** The five money columns every tax report ends with. */
export function figureColumns<T extends TaxFigures>(): ExcelColumn<T>[] {
  return [
    { header: "Taxable Value", width: 16, value: (r) => r.taxable_value, money: true, total: true },
    { header: "CGST", width: 13, value: (r) => r.cgst, money: true, total: true },
    { header: "SGST", width: 13, value: (r) => r.sgst, money: true, total: true },
    { header: "Total Tax", width: 14, value: (r) => r.tax_amount, money: true, total: true },
    { header: "Amount", width: 16, value: (r) => r.total, money: true, total: true },
  ];
}

/** GST summary as an .xlsx workbook: one row per (period, tax rate), as a GST return worksheet
 *  lays it out. */
export async function generateGstSummaryExcel(
  from: string,
  to: string,
  granularity: Granularity,
  saleType?: SaleType | null,
): Promise<Buffer> {
  const rows = reportsRepo.gstSummary(from, to, granularity, saleType);
  return buildTaxWorkbook(
    "GST Summary",
    `GST Summary (rate-wise), ${from} to ${to}${saleTypeHeading(saleType)}`,
    [
      { header: "Period", width: 14, value: (r) => r.bucket },
      { header: "Tax %", width: 14, value: (r) => rateLabel(r.tax_percent) },
      ...figureColumns<(typeof rows)[number]>(),
    ],
    rows,
  );
}

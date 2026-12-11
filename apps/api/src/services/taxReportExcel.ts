import type { SaleType, TaxRateFilter } from "@petropro/shared-types";
import { taxReportsRepo } from "../repositories/taxReports.js";
import { buildTaxWorkbook, figureColumns, rateLabel } from "./gstExcel.js";
import { SALE_TYPE_LABELS, saleTypeHeading } from "../repositories/saleTypes.js";

export type TaxReportKind = "bills" | "items" | "daily" | "monthly";

const SERIES: Record<string, string> = { C: "Cash", R: "Credit", K: "Kerosene" };

function rateFilterLabel(rate: TaxRateFilter): string {
  if (rate === "taxable") return "all taxed items";
  if (rate === "all") return "all items";
  return rateLabel(rate);
}

/** "Mar 2026" for a YYYY-MM bucket, as YVS printed the month's name. */
function monthLabel(bucket: string): string {
  const [year, month] = bucket.split("-").map(Number);
  return `${new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-IN", { month: "short", timeZone: "UTC" })} ${year}`;
}

export async function taxReportExcel(
  kind: TaxReportKind,
  from: string,
  to: string,
  rate: TaxRateFilter,
  saleType?: SaleType | null,
): Promise<{ buffer: Buffer; filename: string }> {
  const range = `${from} to ${to}, ${rateFilterLabel(rate)}${saleTypeHeading(saleType)}`;
  switch (kind) {
    case "bills": {
      const rows = taxReportsRepo.billLines(from, to, rate, saleType);
      return {
        filename: `day-tax-report-${from}-to-${to}.xlsx`,
        buffer: await buildTaxWorkbook(
          "Day Tax Report",
          `Day-wise Tax / GST Statement (bill-wise), ${range}`,
          [
            { header: "Date", width: 12, value: (r) => r.bill_date.slice(0, 10) },
            { header: "Bill No", width: 10, value: (r) => r.bill_number ?? r.bill_no },
            { header: "Series", width: 10, value: (r) => (r.bill_series && SERIES[r.bill_series]) || "" },
            { header: "Sale type", width: 10, value: (r) => SALE_TYPE_LABELS[r.payment_type as SaleType] ?? r.payment_type },
            { header: "Item", width: 28, value: (r) => r.item_name },
            { header: "HSN", width: 10, value: (r) => r.hsn_code },
            { header: "Qty", width: 10, value: (r) => r.qty },
            { header: "Basic Rate", width: 12, value: (r) => r.rate_pretax, money: true },
            { header: "Tax %", width: 14, value: (r) => rateLabel(r.tax_percent) },
            { header: "Net Rate", width: 12, value: (r) => r.rate, money: true },
            ...figureColumns<(typeof rows)[number]>(),
          ],
          rows,
        ),
      };
    }
    case "items": {
      const rows = taxReportsRepo.items(from, to, rate, saleType);
      return {
        filename: `item-wise-tax-${from}-to-${to}.xlsx`,
        buffer: await buildTaxWorkbook(
          "Item-wise Tax",
          `Item-wise Tax / GST Sales Report, ${range}`,
          [
            { header: "Group", width: 18, value: (r) => r.group_name ?? r.group_code ?? "" },
            { header: "Item", width: 28, value: (r) => `${r.item_name} (${r.item_code})` },
            { header: "HSN", width: 10, value: (r) => r.hsn_code },
            { header: "Tax %", width: 14, value: (r) => rateLabel(r.tax_percent) },
            { header: "Qty", width: 12, value: (r) => r.qty },
            ...figureColumns<(typeof rows)[number]>(),
          ],
          rows,
        ),
      };
    }
    case "daily":
    case "monthly": {
      const daily = kind === "daily";
      const rows = taxReportsRepo.periods(from, to, daily ? "day" : "month", rate, saleType);
      return {
        filename: `${daily ? "day-wise" : "month-wise"}-tax-summary-${from}-to-${to}.xlsx`,
        buffer: await buildTaxWorkbook(
          daily ? "Day-wise Summary" : "Month-wise Summary",
          `${daily ? "Periodical Day-wise" : "Yearly Month-wise"} Tax / GST Summary, ${range}`,
          [
            { header: daily ? "Date" : "Month", width: 14, value: (r) => (daily ? r.bucket : monthLabel(r.bucket)) },
            { header: "Bills", width: 8, value: (r) => r.bill_count },
            ...figureColumns<(typeof rows)[number]>(),
          ],
          rows,
        ),
      };
    }
  }
}

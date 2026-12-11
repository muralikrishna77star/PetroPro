"use client";

import { CustomerVehicleReports } from "@/components/CustomerVehicleReports";
import { TaxReportTable, rateLabel } from "@/components/TaxReportTable";

import { Fragment, useEffect, useState } from "react";
import {
  api,
  ApiError,
  downloadAuthed,
  type Granularity,
  type Item,
  type ItemSalesRow,
  type CashierSalesRow,
  type GroupItemSalesRow,
  type HsnSalesRow,
  type PurchaseGroupItemRow,
  type Bill,
  type VehicleSalesRow,
  type SaleType,
  type TaxRateFilter,
  type StockRow,
  type StockSummaryRow,
  type Purchase,
  type MileageReport,
  type MileageReportRow,
  type Customer,
  type CustomerStatement,
  type CustomerStatementQuery,
} from "@/lib/api";
import { useRequireSession } from "@/lib/useSession";
import { toAfterFrom } from "@/lib/dateRange";
import { billLabel } from "@/lib/billNumber";
import { SALE_TYPE_LABELS, saleTypeLabel } from "@/lib/saleTypes";
import { MileageTotals } from "@/components/MileageTotals";
import { Card } from "@/components/Card";

type ReportType =
  | "sales-item"
  | "sales-cashier"
  | "sales-group"
  | "sales-hsn"
  | "bills"
  | "vehicles"
  | "gst"
  | "tax-bills"
  | "tax-items"
  | "tax-daily"
  | "tax-yearly"
  | "stock-summary"
  | "stock"
  | "purchases"
  | "purchases-group"
  | "mileage"
  | "customer-statement";

const REPORT_LABELS: Record<ReportType, string> = {
  "sales-item": "Sales — Item-wise",
  "sales-cashier": "Sales — Cashier-wise",
  "sales-group": "Sales — Group-wise",
  "sales-hsn": "Sales — HSN-wise",
  bills: "Bill Register",
  vehicles: "Vehicle-wise Sales",
  gst: "GST Summary (rate-wise)",
  "tax-bills": "Day Tax / Daily GST Report (bill-wise)",
  "tax-items": "Item-wise Tax / GST Report",
  "tax-daily": "Day-wise Tax / GST Summary",
  "tax-yearly": "Yearly Tax Summary (month-wise)",
  "stock-summary": "Stock Report — Group-wise",
  stock: "Stock Day-book",
  purchases: "Purchases",
  "purchases-group": "Purchases — Group-wise",
  mileage: "Vehicle Mileage",
  "customer-statement": "Customer Statement (Credit)",
};

const GRANULARITY_LABELS: Record<Granularity, string> = {
  day: "Day",
  week: "Weekly",
  month: "Monthly",
  quarter: "Quarterly",
  "half-year": "Half Yearly",
  year: "Yearly",
};

/** Petbill's Tax Reports menu, in its order; shown as their own group in the report picker. */
const TAX_REPORTS: ReportType[] = ["tax-items", "tax-bills", "tax-daily", "tax-yearly", "gst"];

/** The API path for each of Petbill's tax reports (the GST Summary has its own). */
const TAX_KIND = { "tax-bills": "bills", "tax-items": "items", "tax-daily": "daily", "tax-yearly": "monthly" } as const;
type TaxReportType = keyof typeof TAX_KIND;
const isTaxReport = (t: ReportType): t is TaxReportType => t in TAX_KIND;

/** Reports drawn from bills, which the Sale type filter (Cash / Credit / Card / UPI) applies to. */
const hasSaleTypeFilter = (t: ReportType): boolean =>
  t.startsWith("sales-") || t === "bills" || t === "vehicles" || t === "gst" || isTaxReport(t);

/** The financial year (April to March) a date falls in, by its starting year. */
function finYearOf(date: string): number {
  const [year, month] = date.split("-").map(Number);
  return month >= 4 ? year : year - 1;
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

export default function ReportsPage() {
  const session = useRequireSession(["super_admin", "owner", "operator"]);
  const [reportType, setReportType] = useState<ReportType>("sales-item");
  const [from, setFrom] = useState("2020-01-01");
  const [to, setTo] = useState(todayStr());
  const [granularity, setGranularity] = useState<Granularity>("day");
  const [itemCode, setItemCode] = useState("");
  const [vehicleNo, setVehicleNo] = useState("");
  const [rows, setRows] = useState<unknown[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerCode, setCustomerCode] = useState("");
  const [groupByVehicle, setGroupByVehicle] = useState(false);
  const [withOpening, setWithOpening] = useState(false);
  const [mileageStatement, setMileageStatement] = useState(false);
  const [customerMileage, setCustomerMileage] = useState<{ code: string; from: string; to: string; vehicle: string; run: number } | null>(null);
  const [statement, setStatement] = useState<CustomerStatement | null>(null);
  const [vehicleReport, setVehicleReport] = useState<MileageReport | null>(null);
  // Petbill's "VAT %" prompt: 0 there meant every taxed line, which is "taxable" here.
  const [taxRate, setTaxRate] = useState<string>("taxable");
  // "" is every sale type.
  const [saleTypeChoice, setSaleTypeChoice] = useState<SaleType | "">("");
  const [finYear, setFinYear] = useState<number>(finYearOf(todayStr()));
  const [vehicleMatch, setVehicleMatch] = useState<"exact" | "contains">("exact");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Default "to" to the running billing date (docs: businessDateRepo) rather than the wall-clock
  // date — bills post against that date, so it's the last date data actually exists for.
  useEffect(() => {
    if (!session) return;
    api.getBusinessDate(session.token).then((r) => {
      setTo(r.date);
      setFinYear(finYearOf(r.date));
    }).catch(() => undefined);
    // Only needed to tell fuel items (Petrol/Diesel — 3-decimal litre quantities) apart from
    // everything else when rounding Qty columns below.
    api.listItems(session.token).then(setItems).catch(() => undefined);
    api.listCustomers(session.token).then(setCustomers).catch(() => undefined);
  }, [session]);

  const needsGranularity =
    reportType.startsWith("sales-") ||
    reportType === "gst" ||
    reportType === "stock-summary" ||
    reportType === "purchases-group";
  const needsItemFilter = reportType === "stock" || reportType === "stock-summary" || reportType === "purchases";
  const needsVehicle = reportType === "mileage";
  const isStatement = reportType === "customer-statement";
  const isYearly = reportType === "tax-yearly";
  // Yearly Tax Summary asks for a financial year, as Petbill's did, rather than two dates.
  const range = isYearly ? { from: `${finYear}-04-01`, to: `${finYear + 1}-03-31` } : { from, to };
  const rateFilter: TaxRateFilter = taxRate === "taxable" || taxRate === "all" ? taxRate : Number(taxRate);
  const saleType: SaleType | null = hasSaleTypeFilter(reportType) && saleTypeChoice ? saleTypeChoice : null;
  // The rates items actually carry, plus 0 for petrol/diesel (outside GST).
  const taxRates = [...new Set([0, ...items.map((i) => i.tax_percent)])].sort((a, b) => a - b);
  const currentFinYear = finYearOf(todayStr());
  const finYears = Array.from({ length: currentFinYear - 2016 }, (_, i) => currentFinYear - i);
  const statementQuery: CustomerStatementQuery = {
    from,
    to,
    vehicleNo: vehicleNo.trim() || undefined,
    groupByVehicle,
    withOpening,
  };

  async function runReport() {
    if (!session) return;
    setError(null);
    setLoading(true);
    try {
      switch (reportType) {
        case "sales-item":
          setRows(await api.getSalesReport(session.token, "item", from, to, granularity, saleType));
          break;
        case "sales-cashier":
          setRows(await api.getSalesReport(session.token, "cashier", from, to, granularity, saleType));
          break;
        case "sales-group":
          setRows(await api.getSalesReport(session.token, "group-items", from, to, granularity, saleType));
          break;
        case "sales-hsn":
          setRows(await api.getSalesReport(session.token, "hsn", from, to, granularity, saleType));
          break;
        case "purchases-group":
          setRows(await api.getPurchasesByGroup(session.token, from, to, granularity));
          break;
        case "bills":
          setRows(await api.getBillRegister(session.token, from, to, undefined, saleType));
          break;
        case "vehicles":
          setRows(await api.getVehicleSales(session.token, from, to, saleType));
          break;
        case "gst":
          setRows(await api.getGstSummary(session.token, from, to, granularity, saleType));
          break;
        case "tax-bills":
        case "tax-items":
        case "tax-daily":
        case "tax-yearly":
          if (!range.from || !range.to || range.from > range.to) {
            setError("Choose valid From and To dates");
            setRows([]);
            return;
          }
          setRows(await api.getTaxReport(session.token, TAX_KIND[reportType], range.from, range.to, rateFilter, saleType));
          break;
        case "stock-summary":
          setRows(await api.getStockSummary(session.token, from, to, granularity, itemCode || undefined));
          break;
        case "stock":
          setRows(await api.getStockReport(session.token, from, to, itemCode || undefined));
          break;
        case "purchases":
          setRows(await api.getPurchaseReport(session.token, from, to, itemCode || undefined));
          break;
        case "mileage":
          if (!vehicleNo) {
            setError("Enter a vehicle number");
            setRows([]);
            return;
          }
          {
            const report = await api.getMileageReport(session.token, { vehicleNo: vehicleNo.trim(), from, to, match: vehicleMatch });
            setVehicleReport(report);
            setRows(report.rows);
          }
          break;
        case "customer-statement": {
          setStatement(null);
          if (!customerCode) {
            setError("Choose a customer");
            return;
          }
          if (mileageStatement) {
            if (!from || !to || from > to) { setError("Choose valid From and To dates"); return; }
            setCustomerMileage({ code: customerCode, from, to, vehicle: vehicleNo.trim(), run: Date.now() });
            break;
          }
          setCustomerMileage(null);
          const result = await api.getCustomerStatement(session.token, customerCode, statementQuery);
          // Legacy CWS.PRG's own message when the query comes back empty.
          if (result.lines.length === 0) setError("No bills found on specified range");
          else setStatement(result);
          break;
        }
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Report failed");
      setRows([]);
      setStatement(null);
    } finally {
      setLoading(false);
    }
  }

  if (!session) return null;

  return (
    <div className="flex flex-1 flex-col">
      <div className="mx-auto flex w-full flex-1 flex-col gap-6 px-4 py-8">
        <h1 className="text-xl font-semibold text-primary">Reports</h1>

        <Card color="violet" className="flex flex-wrap items-end gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-fg-muted">Report</label>
            <select
              className="rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
              value={reportType}
              onChange={(e) => {
                const next = e.target.value as ReportType;
                setReportType(next);
                setRows([]);
                setStatement(null);
                // Petbill's Day Tax and Item-wise VAT reports were for one date.
                if (next === "tax-bills" || next === "tax-items") setFrom(to);
              }}
            >
              <optgroup label="Sales, stock & customers">
                {(Object.keys(REPORT_LABELS) as ReportType[])
                  .filter((value) => !TAX_REPORTS.includes(value))
                  .map((value) => (
                    <option key={value} value={value}>
                      {REPORT_LABELS[value]}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="Tax reports">
                {TAX_REPORTS.map((value) => (
                  <option key={value} value={value}>
                    {REPORT_LABELS[value]}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>

          {isYearly ? (
            <div>
              <label htmlFor="fin-year" className="mb-1 block text-xs font-medium text-fg-muted">Financial year</label>
              <select
                id="fin-year"
                className="rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                value={finYear}
                onChange={(e) => setFinYear(Number(e.target.value))}
              >
                {finYears.map((y) => (
                  <option key={y} value={y}>
                    {y}-{String(y + 1).slice(2)} (Apr {y} to Mar {y + 1})
                  </option>
                ))}
              </select>
            </div>
          ) : (
          <>
              <div>
                <label className="mb-1 block text-xs font-medium text-fg-muted">From</label>
                <input
                  type="date"
                  className="rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                  value={from}
                  onChange={(e) => {
                    const picked = e.target.value;
                    setFrom(picked);
                    setTo((current) => toAfterFrom(picked, current));
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-fg-muted">To</label>
                <input
                  type="date"
                  className="rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
              </div>
          </>
          )}

          {isTaxReport(reportType) && (
            <div>
              <label htmlFor="tax-rate" className="mb-1 block text-xs font-medium text-fg-muted">Tax rate</label>
              <select
                id="tax-rate"
                className="rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                value={taxRate}
                onChange={(e) => setTaxRate(e.target.value)}
              >
                <option value="taxable">All taxed items</option>
                {taxRates.map((r) => (
                  <option key={r} value={String(r)}>
                    {r === 0 ? "Non-GST only (petrol, diesel)" : `${rateLabel(r)} only`}
                  </option>
                ))}
                <option value="all">All items (incl. non-GST)</option>
              </select>
            </div>
          )}

          {hasSaleTypeFilter(reportType) && (
            <div>
              <label htmlFor="sale-type" className="mb-1 block text-xs font-medium text-fg-muted">Sale type</label>
              <select
                id="sale-type"
                className="rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                value={saleTypeChoice}
                onChange={(e) => {
                  setSaleTypeChoice(e.target.value as SaleType | "");
                  setRows([]);
                }}
              >
                <option value="">All sales</option>
                {(Object.keys(SALE_TYPE_LABELS) as SaleType[]).map((t) => (
                  <option key={t} value={t}>
                    {SALE_TYPE_LABELS[t]} only
                  </option>
                ))}
              </select>
            </div>
          )}

          {needsGranularity && (
            <div>
              <label className="mb-1 block text-xs font-medium text-fg-muted">Granularity</label>
              <select
                className="rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                value={granularity}
                onChange={(e) => setGranularity(e.target.value as Granularity)}
              >
                {Object.entries(GRANULARITY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {needsItemFilter && (
            <div>
              <label className="mb-1 block text-xs font-medium text-fg-muted">Item code (optional)</label>
              <input
                className="rounded-lg border border-border px-3 py-1.5 text-sm uppercase  bg-bg-elevated"
                value={itemCode}
                onChange={(e) => setItemCode(e.target.value)}
              />
            </div>
          )}

          {needsVehicle && (
            <div>
              <label className="mb-1 block text-xs font-medium text-fg-muted">Vehicle number</label>
              <input
                className="rounded-lg border border-border px-3 py-1.5 text-sm uppercase  bg-bg-elevated"
                value={vehicleNo}
                onChange={(e) => setVehicleNo(e.target.value)}
              />
            </div>
          )}
          {needsVehicle && (
            <div>
              <label htmlFor="vehicle-match" className="mb-1 block text-xs font-medium text-fg-muted">Vehicle number is</label>
              <select
                id="vehicle-match"
                className="rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                value={vehicleMatch}
                onChange={(e) => setVehicleMatch(e.target.value as "exact" | "contains")}
              >
                <option value="exact">Exactly like</option>
                <option value="contains">Containing</option>
              </select>
            </div>
          )}

          {isStatement && (
            <>
              <div>
                <label className="mb-1 block text-xs font-medium text-fg-muted">Customer</label>
                <select
                  className="max-w-64 rounded-lg border border-border px-3 py-1.5 text-sm  bg-bg-elevated"
                  value={customerCode}
                  onChange={(e) => setCustomerCode(e.target.value)}
                >
                  <option value="">Select customer…</option>
                  {customers.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name} ({c.code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-fg-muted">Vehicle no. (optional)</label>
                <input
                  className="w-36 rounded-lg border border-border px-3 py-1.5 text-sm uppercase  bg-bg-elevated"
                  value={vehicleNo}
                  onChange={(e) => setVehicleNo(e.target.value)}
                />
              </div>
              <label className="flex items-center gap-2 py-1.5 text-sm">
                <input type="checkbox" checked={mileageStatement} onChange={e => { setMileageStatement(e.target.checked); setStatement(null); setCustomerMileage(null); }} />
                Mileage statement
              </label>
              <label className="flex items-center gap-2 py-1.5 text-sm">
                <input disabled={mileageStatement} type="checkbox" checked={groupByVehicle} onChange={(e) => setGroupByVehicle(e.target.checked)} />
                Group by vehicle
              </label>
              <label className="flex items-center gap-2 py-1.5 text-sm">
                <input disabled={mileageStatement} type="checkbox" checked={withOpening} onChange={(e) => setWithOpening(e.target.checked)} />
                Opening &amp; closing amounts
              </label>
            </>
          )}

          <button
            onClick={runReport}
            disabled={loading}
            className="rounded-lg bg-primary px-4 py-1.5 text-sm font-medium text-white transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            {loading ? "Running..." : "Run report"}
          </button>

          {reportType === "gst" && (
            <button
              onClick={() =>
                downloadAuthed(
                  api.gstExcelUrl(from, to, granularity, saleType),
                  session.token,
                  `gst-summary-${from}-to-${to}${saleType ? `-${saleType}` : ""}.xlsx`,
                ).catch(() => setError("Couldn't download the Excel file"))
              }
              className="rounded-lg border border-border px-3 py-1.5 text-sm "
            >
              Download Excel
            </button>
          )}

          {isTaxReport(reportType) && (
            <button
              onClick={() =>
                downloadAuthed(
                  api.taxExcelUrl(TAX_KIND[reportType], range.from, range.to, rateFilter, saleType),
                  session.token,
                  `${reportType}-${range.from}-to-${range.to}${saleType ? `-${saleType}` : ""}.xlsx`,
                ).catch(() => setError("Couldn't download the Excel file"))
              }
              className="rounded-lg border border-border px-3 py-1.5 text-sm "
            >
              Download Excel
            </button>
          )}

          {isStatement && !mileageStatement && statement && (
            <>
              <button
                onClick={() =>
                  downloadAuthed(
                    api.customerStatementPdfUrl(statement.customer.code, statementQuery),
                    session.token,
                    `statement-${statement.customer.code}-${from}-to-${to}.pdf`,
                    "open",
                  ).catch(() => setError("Couldn't open the PDF"))
                }
                className="rounded-lg border border-border px-3 py-1.5 text-sm "
              >
                Print / PDF
              </button>
              <button
                onClick={() =>
                  downloadAuthed(
                    api.customerStatementPdfUrl(statement.customer.code, statementQuery),
                    session.token,
                    `statement-${statement.customer.code}-${from}-to-${to}.pdf`,
                  ).catch(() => setError("Couldn't download the PDF"))
                }
                className="rounded-lg border border-border px-3 py-1.5 text-sm "
              >
                Download PDF
              </button>
            </>
          )}
        </Card>

        {error && <p className="text-sm text-error">{error}</p>}

        <Card color="violet">
          {isStatement ? (
            mileageStatement ? (customerMileage ? <>
              <p className="mb-3 text-sm font-medium">{customers.find(c => c.code === customerMileage.code)?.name ?? customerMileage.code} ({customerMileage.code})</p>
              <CustomerVehicleReports key={customerMileage.run} token={session.token} customerCode={customerMileage.code} initialVehicle={customerMileage.vehicle} from={customerMileage.from} to={customerMileage.to} mode="mileage" />
            </> : <p className="text-sm text-fg-muted">Select a customer and dates, then run the mileage statement.</p>) : <StatementPreview statement={statement} />
          ) : (
            <>
              {TAX_REPORTS.includes(reportType) ? (
                rows.length === 0 ? (
                  <p className="text-sm text-fg-muted">No data. Choose a report and click &ldquo;Run report&rdquo;.</p>
                ) : (
                  <TaxReportTable kind={reportType as "gst" | TaxReportType} rows={rows} />
                )
              ) : (
                <ReportTable reportType={reportType} rows={rows} items={items} />
              )}
              {reportType === "mileage" && vehicleReport && <MileageTotals report={vehicleReport} />}
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

const FUEL_NAME_RE = /petrol|diesel/i;

/** The statement exactly as it prints — the API renders the legacy CWS/CWSWO/CWSG/CWSGWO form
 *  layouts as fixed-width text, so this only lays the pages out in a monospace font. */
function StatementPreview({ statement }: { statement: CustomerStatement | null }) {
  if (!statement) {
    return (
      <p className="text-sm text-fg-muted">
        Choose a customer and date range, then click &ldquo;Run report&rdquo;.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4 overflow-x-auto">
      <p className="text-xs text-fg-muted">
        Legacy form {statement.form} · {statement.pages.length} page{statement.pages.length === 1 ? "" : "s"} ·{" "}
        {statement.bill_count} bill{statement.bill_count === 1 ? "" : "s"}
      </p>
      {statement.pages.map((page, i) => (
        <pre
          key={i}
          className="w-max rounded-md border border-border bg-white p-4 font-mono text-[11px] leading-tight text-black"
        >
          {page.join("\n").trimEnd()}
        </pre>
      ))}
    </div>
  );
}

function ReportTable({ reportType, rows, items }: { reportType: ReportType; rows: unknown[]; items: Item[] }) {
  if (rows.length === 0) {
    return <p className="text-sm text-fg-muted">No data. Choose a report and click &ldquo;Run report&rdquo;.</p>;
  }

  const money = (n: number) => `₹${n.toFixed(2)}`;

  // Petrol/Diesel are dispensed to three decimal places (litres); every other item's quantity
  // is left as the API returns it. Keyed by item_code since that's what every report row carries.
  const fuelCodes = new Set(items.filter((i) => FUEL_NAME_RE.test(i.name)).map((i) => i.code));
  const qty = (n: number, itemCode: string) => (fuelCodes.has(itemCode) ? Math.round(n * 1000) / 1000 : n);

  switch (reportType) {
    case "sales-item": {
      const data = rows as ItemSalesRow[];
      return (
        <Table
          headers={["Period", "Item", "Qty", "Amount", "Tax"]}
          rows={data.map((r) => [r.bucket, `${r.item_name} (${r.item_code})`, qty(r.qty, r.item_code), money(r.amount), money(r.tax_amount)])}
        />
      );
    }
    case "sales-cashier": {
      const data = rows as CashierSalesRow[];
      return (
        <Table
          headers={["Period", "Cashier", "Bills", "Amount"]}
          rows={data.map((r) => [r.bucket, `${r.cashier_name} (${r.user_id})`, r.bill_count, money(r.amount)])}
        />
      );
    }
    case "sales-group": {
      return (
        <GroupedTable
          rows={rows as GroupItemSalesRow[]}
          columns={[
            { header: "Qty", value: (r) => qty(r.qty, r.item_code) },
            { header: "Amount", value: (r) => r.amount, format: money },
            { header: "Tax", value: (r) => r.tax_amount, format: money },
          ]}
        />
      );
    }
    case "sales-hsn": {
      const data = rows as HsnSalesRow[];
      return (
        <Table
          headers={["Period", "HSN Code", "Qty", "Taxable value", "Tax", "Total"]}
          rows={data.map((r) => [
            r.bucket,
            r.hsn_code ?? "Not set",
            r.qty,
            money(r.taxable_value),
            money(r.tax_amount),
            money(r.total),
          ])}
        />
      );
    }
    case "purchases-group": {
      return (
        <GroupedTable
          rows={rows as PurchaseGroupItemRow[]}
          columns={[
            { header: "Qty", value: (r) => qty(r.qty, r.item_code) },
            { header: "Value", value: (r) => r.value, format: money },
          ]}
        />
      );
    }
    case "bills": {
      const data = rows as Bill[];
      return (
        <Table
          headers={["Bill #", "Date", "Sale type", "Vehicle", "Customer", "Total", "Status"]}
          rows={data.map((b) => [
            billLabel(b),
            b.bill_date,
            saleTypeLabel(b.payment_type),
            b.vehicle_no ?? "—",
            b.customer_code ?? "—",
            money(b.grand_total),
            b.status,
          ])}
        />
      );
    }
    case "vehicles": {
      const data = rows as VehicleSalesRow[];
      return (
        <Table
          headers={["Vehicle", "Bills", "Amount"]}
          rows={data.map((r) => [r.vehicle_no, r.bill_count, money(r.amount)])}
        />
      );
    }
    case "stock-summary": {
      return (
        <GroupedTable
          rows={rows as StockSummaryRow[]}
          columns={[
            { header: "Opening", value: (r) => qty(r.opening, r.item_code) },
            { header: "Purchases", value: (r) => qty(r.purchases, r.item_code) },
            { header: "Consumption", value: (r) => qty(r.consumption, r.item_code) },
            { header: "Closing", value: (r) => qty(r.closing, r.item_code) },
          ]}
        />
      );
    }
    case "stock": {
      const data = rows as StockRow[];
      return (
        <Table
          headers={["Item", "Date", "Opening", "Receipts", "Sales", "Closing", "Balance", "Dip stock", "Gain / loss"]}
          rows={data.map((r) => [
            r.item_code,
            r.sdate,
            qty(r.opening, r.item_code),
            qty(r.receipts, r.item_code),
            qty(r.sales, r.item_code),
            qty(r.closing, r.item_code),
            qty(r.balance, r.item_code),
            r.dip_stock != null ? qty(r.dip_stock, r.item_code) : "—",
            r.dip_variance != null ? `${r.dip_variance > 0 ? "+" : ""}${qty(r.dip_variance, r.item_code)}` : "—",
          ])}
        />
      );
    }
    case "purchases": {
      const data = rows as Purchase[];
      return (
        <Table
          headers={["Date", "Item", "Qty", "Value", "Invoice"]}
          rows={data.map((r) => [r.pur_date, r.item_code, qty(r.qty, r.item_code), money(r.value), r.invoice_no ?? "—"])}
        />
      );
    }
    case "mileage": {
      const data = rows as MileageReportRow[];
      return (
        <Table
          headers={["Bill Date", "Bill No", "Vehicle", "Item", "Previous km", "KMR", "Mileage", "Qty", "Rate", "Amount"]}
          rows={data.map((r) => [
            r.bill_date,
            r.bill_number ?? r.bill_no,
            r.vehicle_no ?? "—",
            r.item_name,
            r.odometer_prev ?? "—",
            r.odometer_curr ?? "—",
            r.mileage !== null ? r.mileage.toFixed(2) : "—",
            qty(r.qty, r.item_code),
            money(r.rate),
            money(r.amount),
          ])}
        />
      );
    }
  }
}

/** A cell reads as numeric if it's a raw number, or a string that's purely a formatted number
 *  (money via the `money()` helper, a percent, a plain decimal) — used to right-align number
 *  columns without threading per-column type metadata through every report's column list. */
function isNumericCell(cell: string | number): boolean {
  if (typeof cell === "number") return true;
  return /^-?₹?[\d,]+(\.\d+)?%?$/.test(cell.trim());
}

/** A column is numeric if every cell in it is either numeric or the "—" placeholder used for
 *  nulls — keeps the whole column's alignment consistent rather than flickering per row. */
function isNumericColumn(rows: (string | number)[][], colIndex: number): boolean {
  return rows.length > 0 && rows.every((r) => r[colIndex] === "—" || isNumericCell(r[colIndex]));
}

function Table({ headers, rows }: { headers: string[]; rows: (string | number)[][] }) {
  const numericCols = headers.map((_, i) => isNumericColumn(rows, i));

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-border ">
            {headers.map((h, i) => (
              <th key={h} className={`py-2 pr-4 font-medium ${numericCols[i] ? "text-right" : ""}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-border ">
              {row.map((cell, j) => (
                <td key={j} className={`py-2 pr-4 ${numericCols[j] ? "text-right tabular-nums" : ""}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface GroupedRow {
  bucket: string;
  group_code: string | null;
  group_name: string | null;
  item_code: string;
  item_name: string;
}

interface GroupedColumn<T> {
  header: string;
  value: (row: T) => number;
  format?: (n: number) => string;
}

/** Shared shape for every "group subtotal + item rows beneath it" report (Sales, Purchases,
 *  Stock Summary — all group-wise views of an item-centric report): a bold group subtotal row
 *  (rolled up client-side from the same item rows the API already returns, so there's no second
 *  query) followed by its indented item rows, repeated per period bucket. `columns` supplies the
 *  numeric fields to sum/render — everything else (grouping, layout) is shared. */
function GroupedTable<T extends GroupedRow>({ rows, columns }: { rows: T[]; columns: GroupedColumn<T>[] }) {
  if (rows.length === 0) {
    return <p className="text-sm text-fg-muted">No data. Choose a report and click &ldquo;Run report&rdquo;.</p>;
  }

  const groups: { bucket: string; group_code: string | null; group_name: string | null; items: T[] }[] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && last.bucket === row.bucket && last.group_code === row.group_code) {
      last.items.push(row);
    } else {
      groups.push({ bucket: row.bucket, group_code: row.group_code, group_name: row.group_name, items: [row] });
    }
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-border">
            <th className="py-2 pr-4 font-medium">Period</th>
            <th className="py-2 pr-4 font-medium">Group / Item</th>
            {columns.map((c) => (
              <th key={c.header} className="py-2 pr-4 text-right font-medium">
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {groups.map((group, gi) => (
            <Fragment key={`${group.bucket}-${group.group_code}-${gi}`}>
              <tr className="border-b border-border bg-card-hover font-semibold">
                <td className="py-2 pr-4">{group.bucket}</td>
                <td className="py-2 pr-4">{group.group_name ?? group.group_code ?? "—"}</td>
                {columns.map((c) => {
                  const total = group.items.reduce((sum, r) => sum + c.value(r), 0);
                  return (
                    <td key={c.header} className="py-2 pr-4 text-right tabular-nums">
                      {c.format ? c.format(total) : total}
                    </td>
                  );
                })}
              </tr>
              {group.items.map((item, ii) => (
                <tr
                  key={`${group.bucket}-${group.group_code}-${item.item_code}-${ii}`}
                  className="border-b border-border text-fg-muted"
                >
                  <td className="py-1.5 pr-4" />
                  <td className="py-1.5 pr-4 pl-6">
                    {item.item_name} ({item.item_code})
                  </td>
                  {columns.map((c) => (
                    <td key={c.header} className="py-1.5 pr-4 text-right tabular-nums">
                      {c.format ? c.format(c.value(item)) : c.value(item)}
                    </td>
                  ))}
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

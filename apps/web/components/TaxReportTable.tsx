"use client";

import { Fragment, type ReactNode } from "react";
import type { GstSummaryRow, TaxBillLineRow, TaxItemRow, TaxPeriodRow } from "@/lib/api";
import { billLabel } from "@/lib/billNumber";
import { saleTypeLabel } from "@/lib/saleTypes";

/** The five figures every tax report row ends with. */
interface Figures {
  taxable_value: number;
  cgst: number;
  sgst: number;
  tax_amount: number;
  total: number;
}

export type TaxReportKind = "tax-bills" | "tax-items" | "tax-daily" | "tax-yearly" | "gst";

const FIGURE_HEADERS = ["Taxable value", "CGST", "SGST", "Total tax", "Amount"];

const money = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Fuel is outside GST, so its 0% reads as what it is rather than as a GST rate. */
export function rateLabel(taxPercent: number): string {
  return taxPercent === 0 ? "Non-GST" : `${taxPercent}%`;
}

function sum(rows: Figures[]): Figures {
  const add = (key: keyof Figures) => Math.round(rows.reduce((s, r) => s + r[key], 0) * 100) / 100;
  return { taxable_value: add("taxable_value"), cgst: add("cgst"), sgst: add("sgst"), tax_amount: add("tax_amount"), total: add("total") };
}

function figureCells(f: Figures, className = "") {
  return [f.taxable_value, f.cgst, f.sgst, f.tax_amount, f.total].map((n, i) => (
    <td key={i} className={`py-1.5 pr-4 text-right tabular-nums ${className}`}>
      {money(n)}
    </td>
  ));
}

/** "Mar 2026" for YYYY-MM, as Petbill's Yearly VAT Statement printed the month. */
function monthLabel(bucket: string): string {
  const [year, month] = bucket.split("-").map(Number);
  return `${new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-IN", { month: "short", timeZone: "UTC" })} ${year}`;
}

function TaxTable({
  headers,
  leadingRight = [],
  children,
  totals,
  totalLabelSpan,
}: {
  headers: string[];
  /** Indexes of the leading (non-figure) headers to right-align. */
  leadingRight?: number[];
  children: ReactNode;
  totals: Figures;
  totalLabelSpan: number;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-border">
            {headers.map((h, i) => (
              <th key={h} className={`py-2 pr-4 font-medium ${leadingRight.includes(i) ? "text-right" : ""}`}>
                {h}
              </th>
            ))}
            {FIGURE_HEADERS.map((h) => (
              <th key={h} className="py-2 pr-4 text-right font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
        <tfoot>
          <tr className="border-t-2 border-border font-semibold">
            <td colSpan={totalLabelSpan} className="py-2 pr-4">
              Total
            </td>
            {figureCells(totals)}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

const empty = <p className="text-sm text-fg-muted">No taxed sales in this range. Try another date or rate.</p>;

export function TaxReportTable({ kind, rows }: { kind: TaxReportKind; rows: unknown[] }) {
  if (rows.length === 0) return empty;

  switch (kind) {
    case "tax-bills": {
      const data = rows as TaxBillLineRow[];
      return (
        <TaxTable
          headers={["Date", "Bill", "Sale type", "Item", "HSN", "Qty", "Basic rate", "Tax %", "Net rate"]}
          leadingRight={[5, 6, 7, 8]}
          totals={sum(data)}
          totalLabelSpan={9}
        >
          {data.map((r, i) => (
            <tr key={`${r.bill_no}-${i}`} className="border-b border-border">
              <td className="py-1.5 pr-4 whitespace-nowrap">{r.bill_date.slice(0, 10)}</td>
              <td className="py-1.5 pr-4 whitespace-nowrap">{billLabel(r)}</td>
              <td className="py-1.5 pr-4">{saleTypeLabel(r.payment_type)}</td>
              <td className="py-1.5 pr-4">{r.item_name}</td>
              <td className="py-1.5 pr-4">{r.hsn_code ?? "—"}</td>
              <td className="py-1.5 pr-4 text-right tabular-nums">{r.qty}</td>
              <td className="py-1.5 pr-4 text-right tabular-nums">{money(r.rate_pretax)}</td>
              <td className="py-1.5 pr-4 text-right">{rateLabel(r.tax_percent)}</td>
              <td className="py-1.5 pr-4 text-right tabular-nums">{money(r.rate)}</td>
              {figureCells(r)}
            </tr>
          ))}
        </TaxTable>
      );
    }
    case "tax-items": {
      // IWR11V's layout: each group's items, then "Subtotal for <group>", then the grand total.
      const data = rows as TaxItemRow[];
      const groups: { code: string | null; name: string | null; items: TaxItemRow[] }[] = [];
      for (const row of data) {
        const last = groups[groups.length - 1];
        if (last && last.code === row.group_code) last.items.push(row);
        else groups.push({ code: row.group_code, name: row.group_name, items: [row] });
      }
      return (
        <TaxTable headers={["Item", "HSN", "Tax %", "Qty"]} leadingRight={[2, 3]} totals={sum(data)} totalLabelSpan={4}>
          {groups.map((g, gi) => (
            <Fragment key={`${g.code}-${gi}`}>
              <tr className="border-b border-border bg-card-hover">
                <td colSpan={9} className="py-1.5 pr-4 font-semibold">
                  {g.name ?? g.code ?? "No group"}
                </td>
              </tr>
              {g.items.map((r) => (
                <tr key={`${r.item_code}-${r.tax_percent}`} className="border-b border-border">
                  <td className="py-1.5 pr-4 pl-4">
                    {r.item_name} ({r.item_code})
                  </td>
                  <td className="py-1.5 pr-4">{r.hsn_code ?? "—"}</td>
                  <td className="py-1.5 pr-4 text-right">{rateLabel(r.tax_percent)}</td>
                  <td className="py-1.5 pr-4 text-right tabular-nums">{r.qty}</td>
                  {figureCells(r)}
                </tr>
              ))}
              {groups.length > 1 && (
                <tr className="border-b border-border font-medium text-fg-muted">
                  <td colSpan={4} className="py-1.5 pr-4 pl-4">
                    Subtotal for {g.name ?? g.code ?? "no group"}
                  </td>
                  {figureCells(sum(g.items))}
                </tr>
              )}
            </Fragment>
          ))}
        </TaxTable>
      );
    }
    case "tax-daily":
    case "tax-yearly": {
      const data = rows as TaxPeriodRow[];
      const daily = kind === "tax-daily";
      return (
        <TaxTable headers={[daily ? "Date" : "Month", "Bills"]} leadingRight={[1]} totals={sum(data)} totalLabelSpan={2}>
          {data.map((r) => (
            <tr key={r.bucket} className="border-b border-border">
              <td className="py-1.5 pr-4 whitespace-nowrap">{daily ? r.bucket : monthLabel(r.bucket)}</td>
              <td className="py-1.5 pr-4 text-right tabular-nums">{r.bill_count}</td>
              {figureCells(r)}
            </tr>
          ))}
        </TaxTable>
      );
    }
    case "gst": {
      const data = rows as GstSummaryRow[];
      return (
        <TaxTable headers={["Period", "Tax %"]} leadingRight={[1]} totals={sum(data)} totalLabelSpan={2}>
          {data.map((r) => (
            <tr key={`${r.bucket}-${r.tax_percent}`} className="border-b border-border">
              <td className="py-1.5 pr-4 whitespace-nowrap">{r.bucket}</td>
              <td className="py-1.5 pr-4 text-right">{rateLabel(r.tax_percent)}</td>
              {figureCells(r)}
            </tr>
          ))}
        </TaxTable>
      );
    }
  }
}

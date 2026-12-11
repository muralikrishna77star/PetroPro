import type { SaleType } from "@petropro/shared-types";

/**
 * The sale types a bill is made with in Billing (bills.payment_type). Card, UPI and Daily Credit
 * bills take Cash series numbers (repositories/billNumbers.ts), so the bill series alone can't
 * single them out: the reports' Sale type filter goes by payment_type instead. Daily Credit is a
 * sub type of Cash for Daily Creditors (services/dailyCredit.ts).
 */
export const SALE_TYPES: readonly SaleType[] = ["cash", "daily_credit", "credit", "card", "upi"];

export const SALE_TYPE_LABELS: Record<SaleType, string> = {
  cash: "Cash",
  daily_credit: "Daily Credit",
  credit: "Credit",
  card: "Card",
  upi: "UPI",
};

/** The sale type a bill shows on anything printed or shared with the customer: Daily Credit bills
 *  read as Cash, as the owner decided (2026-12-11). They're told apart only inside PetroPro:
 *  the Daily Credit page, Billing's lookup, reports, ledgers and statements. */
export function printedSaleType(paymentType: string): string {
  return paymentType === "daily_credit" ? "cash" : paymentType;
}

/** The `sale_type` query value: `null` for every sale type (missing, empty or "all"), `undefined`
 *  for anything that isn't a sale type. */
export function parseSaleType(value: string | undefined): SaleType | null | undefined {
  if (value === undefined || value === "" || value === "all") return null;
  return (SALE_TYPES as string[]).includes(value) ? (value as SaleType) : undefined;
}

/** An `AND …` condition on the bills table (aliased `alias`), empty for every sale type. */
export function saleTypeClause(saleType: SaleType | null | undefined, alias = "b"): { sql: string; params: string[] } {
  if (!saleType) return { sql: "", params: [] };
  return { sql: `AND ${alias ? `${alias}.` : ""}payment_type = ?`, params: [saleType] };
}

/** ", Card sales only" for a report's heading; nothing for every sale type. */
export function saleTypeHeading(saleType: SaleType | null | undefined): string {
  return saleType ? `, ${SALE_TYPE_LABELS[saleType]} sales only` : "";
}

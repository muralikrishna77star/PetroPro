import type { SaleType } from "@petropro/shared-types";

/** The sale types Billing offers, in its order, as the reports' Sale type filter shows them.
 *  Daily Credit is a sub type of Cash; Card, UPI and Daily Credit bills take Cash series numbers. */
export const SALE_TYPE_LABELS: Record<SaleType, string> = {
  cash: "Cash",
  daily_credit: "Daily Credit",
  credit: "Credit",
  card: "Card",
  upi: "UPI",
};

/** How a bill's payment_type reads on screen. */
export function saleTypeLabel(type: string | null | undefined): string {
  if (!type) return "";
  return SALE_TYPE_LABELS[type as SaleType] ?? type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, " ");
}

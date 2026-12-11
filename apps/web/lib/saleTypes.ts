import type { SaleType } from "@petropro/shared-types";

/** The sale types Billing offers, in its order, as the reports' Sale type filter shows them.
 *  Card and UPI bills are numbered in the Cash series. */
export const SALE_TYPE_LABELS: Record<SaleType, string> = { cash: "Cash", credit: "Credit", card: "Card", upi: "UPI" };

/** How a bill's payment_type reads on screen. */
export function saleTypeLabel(type: string | null | undefined): string {
  if (!type) return "";
  return SALE_TYPE_LABELS[type as SaleType] ?? type.charAt(0).toUpperCase() + type.slice(1);
}

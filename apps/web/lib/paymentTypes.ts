/** How a bill's payment type reads on screen: 'fleet_card' is "Fleet Card", the rest capitalised. */
const LABELS: Record<string, string> = {
  cash: "Cash",
  credit: "Credit",
  card: "Card",
  upi: "UPI",
  fleet_card: "Fleet Card",
};

export function paymentTypeLabel(type: string | null | undefined): string {
  if (!type) return "";
  return LABELS[type] ?? type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, " ");
}

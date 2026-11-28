/** The number printed on a bill (per financial year and series), or the internal id on a bill
 *  without one. Use this for anything people read; keep `bill_no` for links and API calls. */
export function shownBillNo(bill: { bill_no: number; bill_number?: number | null }): number {
  return bill.bill_number ?? bill.bill_no;
}

/** "Cash" / "Credit" for a typed series, so a number shared by both still reads unambiguously. */
export function billSeriesName(series: string | null | undefined): string | null {
  if (series === "C") return "Cash";
  if (series === "R") return "Credit";
  if (series === "K") return "Kerosene";
  return null;
}

/** e.g. "Credit #8246", or "#24969" for a bill whose series doesn't name a type. */
export function billLabel(bill: { bill_no: number; bill_number?: number | null; bill_series?: string | null }): string {
  const series = billSeriesName(bill.bill_series);
  return `${series ? `${series} ` : ""}#${shownBillNo(bill)}`;
}

/** A From date has been picked: To moves up to it if To is now earlier, so the range never runs
 *  backwards. A To date on or after the new From is left alone. Dates are "YYYY-MM-DD". */
export function toAfterFrom(from: string, to: string): string {
  return from && to && to < from ? from : to;
}

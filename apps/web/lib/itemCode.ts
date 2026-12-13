import type { Item } from "@/lib/api";

/** Next item code in a group, as the legacy item master numbers them: the group code, then a
 *  number of at least two digits (A01 … A09, A10). Counts on from the group's highest number, so
 *  gaps aren't refilled, and skips any code already used by an item in another group. */
export function nextItemCode(items: Pick<Item, "code" | "group_code">[], groupCode: string): string {
  const numbers = items
    .filter((i) => i.group_code === groupCode && i.code.startsWith(groupCode))
    .map((i) => i.code.slice(groupCode.length))
    .filter((rest) => /^\d+$/.test(rest))
    .map(Number);
  const taken = new Set(items.map((i) => i.code));
  let next = Math.max(0, ...numbers) + 1;
  const codeFor = (n: number) => groupCode + String(n).padStart(2, "0");
  while (taken.has(codeFor(next))) next++;
  return codeFor(next);
}

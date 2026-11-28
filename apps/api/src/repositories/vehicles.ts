import { db } from "../db/client.js";

export interface Vehicle {
  vehicle_no: string;
  customer_code: string | null;
  fleet_card: string | null;
}

export interface VehicleWithUsage extends Vehicle {
  bill_count: number;
  last_bill_date: string | null;
}

export interface NearMatchGroup {
  /** "same": the numbers differ only in spaces, hyphens or case. "similar": one character apart
   *  (a typo, two characters swapped, or O/0 and I/1 mixed up) — possibly two real vehicles. */
  kind: "same" | "similar";
  vehicles: VehicleWithUsage[];
}

export interface NearMatchPage {
  groups: NearMatchGroup[];
  /** Groups of the chosen kind (or all), before paging. */
  total: number;
  total_same: number;
  total_similar: number;
}

export interface MergeResult {
  kept: string;
  merged: string[];
  bills: number;
  pending_transactions: number;
  mileage_entries: number;
  orders: number;
}

/** A vehicle number reduced to what identifies the plate: capitals and digits only, so
 *  "tn 01-ab 1234" and "TN01AB1234" are the same vehicle. New vehicles are stored in this form. */
export function vehicleKey(vehicleNo: string): string {
  return vehicleNo.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// Letters and digits that get keyed in for one another on number plates.
function confusableKey(key: string): string {
  return key.replace(/O/g, "0").replace(/[IL]/g, "1");
}

/** Whether two keys are at most one edit apart: one character changed, added, dropped, or two
 *  neighbours swapped (optimal string alignment distance <= 1). */
function oneEditApart(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diffs: number[] = [];
    for (let i = 0; i < a.length && diffs.length <= 2; i++) if (a[i] !== b[i]) diffs.push(i);
    if (diffs.length === 1) return true;
    return diffs.length === 2 && diffs[1] === diffs[0] + 1 && a[diffs[0]] === b[diffs[1]] && a[diffs[1]] === b[diffs[0]];
  }
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < shorter.length && shorter[i] === longer[i]) i++;
  return shorter.slice(i) === longer.slice(i + 1);
}

/** Keys of vehicles that were looked at and confirmed to be different vehicles, so they stop
 *  showing up as near matches. Stored as an ordered pair. */
function distinctPairs(): Set<string> {
  const rows = db.prepare("SELECT key_a, key_b FROM vehicle_distinct_pairs").all() as { key_a: string; key_b: string }[];
  return new Set(rows.map((r) => `${r.key_a}|${r.key_b}`));
}

function pairId(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** Fills vehicle_key for rows written without it (legacy imports insert vehicles directly). */
function backfillKeys(): void {
  const rows = db.prepare("SELECT vehicle_no FROM vehicles WHERE vehicle_key IS NULL").all() as { vehicle_no: string }[];
  const update = db.prepare("UPDATE vehicles SET vehicle_key = ? WHERE vehicle_no = ?");
  for (const row of rows) update.run(vehicleKey(row.vehicle_no), row.vehicle_no);
}

function vehiclesWithUsage(): VehicleWithUsage[] {
  return db
    .prepare(
      `SELECT v.vehicle_no, v.customer_code, v.fleet_card,
              COUNT(b.bill_no) AS bill_count, MAX(b.bill_date) AS last_bill_date
         FROM vehicles v LEFT JOIN bills b ON b.vehicle_no = v.vehicle_no
        GROUP BY v.vehicle_no`,
    )
    .all() as unknown as VehicleWithUsage[];
}

/** Every vehicle by cleaned-up number; within each, busiest first, then the one with an owner,
 *  then the one already written without spaces — so the first is the one to keep. */
function byCleanNumber(vehicles: VehicleWithUsage[]): Map<string, VehicleWithUsage[]> {
  const byKey = new Map<string, VehicleWithUsage[]>();
  for (const v of vehicles) {
    const key = vehicleKey(v.vehicle_no);
    if (key.length >= 2) byKey.set(key, [...(byKey.get(key) ?? []), v]);
  }
  const spaced = (v: VehicleWithUsage) => Number(v.vehicle_no !== vehicleKey(v.vehicle_no));
  for (const list of byKey.values()) {
    list.sort(
      (a, b) =>
        b.bill_count - a.bill_count || Number(Boolean(b.customer_code)) - Number(Boolean(a.customer_code)) || spaced(a) - spaced(b),
    );
  }
  return byKey;
}

function sameGroups(): VehicleWithUsage[][] {
  return [...byCleanNumber(vehiclesWithUsage()).values()].filter((list) => list.length > 1);
}

/** The writes behind a merge, for a caller that holds the transaction. */
function foldInto(keep: string, merge: string[]): MergeResult {
  const kept = vehiclesRepo.get(keep);
  if (!kept) throw new Error(`Vehicle ${keep} not found`);
  const others = [...new Set(merge)].filter((no) => no !== keep);
  if (others.length === 0) throw new Error("Choose at least one other vehicle number to merge");
  const merged = others.map((no) => {
    const vehicle = vehiclesRepo.get(no);
    if (!vehicle) throw new Error(`Vehicle ${no} not found`);
    return vehicle;
  });

  const result: MergeResult = { kept: keep, merged: others, bills: 0, pending_transactions: 0, mileage_entries: 0, orders: 0 };
  const owner = kept.customer_code ?? merged.find((v) => v.customer_code)?.customer_code ?? null;
  const card = kept.fleet_card ?? merged.find((v) => v.fleet_card)?.fleet_card ?? null;
  db.prepare("UPDATE vehicles SET customer_code = ?, fleet_card = ? WHERE vehicle_no = ?").run(owner, card, keep);
  for (const no of others) {
    result.bills += Number(db.prepare("UPDATE bills SET vehicle_no = ? WHERE vehicle_no = ?").run(keep, no).changes);
    result.pending_transactions += Number(
      db.prepare("UPDATE pending_transactions SET vehicle_no = ? WHERE vehicle_no = ?").run(keep, no).changes,
    );
    result.mileage_entries += Number(db.prepare("UPDATE mileage_log SET vehicle_no = ? WHERE vehicle_no = ?").run(keep, no).changes);
    result.orders += Number(db.prepare("UPDATE orders SET vehicle_no = ? WHERE vehicle_no = ?").run(keep, no).changes);
    db.prepare("UPDATE fleet_cards SET vehicle_no = ? WHERE vehicle_no = ?").run(keep, no);
    // Remember the old number, and move any older aliases of it along, so it resolves to `keep`.
    db.prepare("UPDATE vehicle_aliases SET vehicle_no = ? WHERE vehicle_no = ?").run(keep, no);
    if (vehicleKey(no) !== vehicleKey(keep)) {
      db.prepare(
        "INSERT INTO vehicle_aliases (alias_key, vehicle_no) VALUES (?, ?) ON CONFLICT(alias_key) DO UPDATE SET vehicle_no = excluded.vehicle_no",
      ).run(vehicleKey(no), keep);
    }
    db.prepare("DELETE FROM vehicles WHERE vehicle_no = ?").run(no);
  }
  return result;
}

export const vehiclesRepo = {
  list(): Vehicle[] {
    return db
      .prepare("SELECT vehicle_no, customer_code, fleet_card FROM vehicles ORDER BY vehicle_no")
      .all() as unknown as Vehicle[];
  },

  /** The vehicle box's suggestions: numbers starting with what's typed (spaces and hyphens
   *  ignored) first, then ones containing it, optionally only one customer's. The full master is
   *  far too big (100,000+ numbers) to send to a tablet. */
  search(options: { q?: string; customerCode?: string | null; limit?: number }): { vehicles: Vehicle[]; total: number } {
    backfillKeys();
    const key = vehicleKey(options.q ?? "");
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (options.customerCode) {
      where.push("customer_code = ?");
      params.push(options.customerCode);
    }
    if (key) {
      where.push("instr(vehicle_key, ?) > 0");
      params.push(key);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const limit = Math.min(Math.max(1, options.limit ?? 50), 500);
    const vehicles = db
      .prepare(
        `SELECT vehicle_no, customer_code, fleet_card FROM vehicles ${clause}
          ORDER BY ${key ? "instr(vehicle_key, ?) = 1 DESC," : ""} vehicle_no LIMIT ?`,
      )
      .all(...params, ...(key ? [key] : []), limit) as unknown as Vehicle[];
    const total = (db.prepare(`SELECT COUNT(*) AS n FROM vehicles ${clause}`).get(...params) as { n: number }).n;
    return { vehicles, total };
  },

  /** For a number as typed: the vehicle on file it means (see resolve), and if there's none, up
   *  to three on file one character away — Billing's "Did you mean". */
  lookup(typed: string): { match: Vehicle | null; similar: Vehicle[] } {
    const match = vehiclesRepo.resolve(typed) ?? null;
    if (match) return { match, similar: [] };
    const key = confusableKey(vehicleKey(typed));
    if (key.length < 6) return { match: null, similar: [] };
    backfillKeys();
    const candidates = db
      .prepare(
        `SELECT vehicle_no, customer_code, fleet_card, vehicle_key FROM vehicles
          WHERE length(vehicle_key) BETWEEN ? AND ?`,
      )
      .all(key.length - 1, key.length + 1) as unknown as (Vehicle & { vehicle_key: string })[];
    const similar = candidates
      .filter((v) => oneEditApart(confusableKey(v.vehicle_key ?? vehicleKey(v.vehicle_no)), key))
      .slice(0, 3)
      .map(({ vehicle_no, customer_code, fleet_card }) => ({ vehicle_no, customer_code, fleet_card }));
    return { match: null, similar };
  },

  listByCustomer(customerCode: string): Vehicle[] {
    return db
      .prepare("SELECT vehicle_no, customer_code, fleet_card FROM vehicles WHERE customer_code = ? ORDER BY vehicle_no")
      .all(customerCode) as unknown as Vehicle[];
  },

  get(vehicleNo: string): Vehicle | undefined {
    return db
      .prepare("SELECT vehicle_no, customer_code, fleet_card FROM vehicles WHERE vehicle_no = ?")
      .get(vehicleNo) as Vehicle | undefined;
  },

  /** The vehicle on file for a number as typed: an exact match first, otherwise the one that
   *  differs only in spaces, hyphens or case, otherwise the vehicle it was merged into. */
  resolve(vehicleNo: string): Vehicle | undefined {
    const typed = vehicleNo.trim();
    if (!typed) return undefined;
    const exact = vehiclesRepo.get(typed);
    if (exact) return exact;
    backfillKeys();
    const key = vehicleKey(typed);
    const byKey = db
      .prepare(
        `SELECT vehicle_no, customer_code, fleet_card FROM vehicles WHERE vehicle_key = ?
          ORDER BY customer_code IS NULL, vehicle_no LIMIT 1`,
      )
      .get(key) as Vehicle | undefined;
    if (byKey) return byKey;
    const alias = db.prepare("SELECT vehicle_no FROM vehicle_aliases WHERE alias_key = ?").get(key) as
      | { vehicle_no: string }
      | undefined;
    return alias ? vehiclesRepo.get(alias.vehicle_no) : undefined;
  },

  create(input: Vehicle): Vehicle {
    db.prepare("INSERT INTO vehicles (vehicle_no, customer_code, fleet_card, vehicle_key) VALUES (?, ?, ?, ?)").run(
      input.vehicle_no,
      input.customer_code ?? null,
      input.fleet_card ?? null,
      vehicleKey(input.vehicle_no),
    );
    return vehiclesRepo.get(input.vehicle_no) as Vehicle;
  },

  setOwner(vehicleNo: string, customerCode: string | null): Vehicle | undefined {
    db.prepare("UPDATE vehicles SET customer_code = ? WHERE vehicle_no = ?").run(customerCode, vehicleNo);
    return vehiclesRepo.get(vehicleNo);
  },

  /** The vehicle for a number as typed, adding it to the master when it's new. A new vehicle,
   *  or one on file with no owner yet, is put under `customerCode` when one is given; a vehicle
   *  already owned by a customer keeps its owner. */
  findOrCreate(vehicleNo: string, customerCode?: string | null): Vehicle {
    const existing = vehiclesRepo.resolve(vehicleNo);
    if (existing) {
      if (customerCode && !existing.customer_code) return vehiclesRepo.setOwner(existing.vehicle_no, customerCode) as Vehicle;
      return existing;
    }
    return vehiclesRepo.create({ vehicle_no: vehicleKey(vehicleNo), customer_code: customerCode ?? null, fleet_card: null });
  },

  /** Vehicle numbers that look like the same vehicle keyed in different ways, for the Vehicles
   *  screen's merge tool, busiest first. "same" groups are every number with one cleaned-up form;
   *  "similar" ones are pairs of numbers one character apart — kept as pairs, since chaining them
   *  would sweep a fleet's sequential plates (…1234, …1235, …1236) into one group. Pairs confirmed
   *  as different vehicles (markDistinct) are left out.
   *
   *  Finding one-character neighbours among 100,000+ plates uses a deletion index: two keys one
   *  edit apart always share a key with one character removed, so only those are compared. */
  nearMatches(options: { kind?: "same" | "similar"; limit?: number; offset?: number } = {}): NearMatchPage {
    const byKey = byCleanNumber(vehiclesWithUsage());
    const bills = (list: VehicleWithUsage[]) => list.reduce((sum, v) => sum + v.bill_count, 0);
    const byBills = (a: VehicleWithUsage, b: VehicleWithUsage) => b.bill_count - a.bill_count;

    const same: NearMatchGroup[] = [...byKey.values()]
      .filter((list) => list.length > 1)
      .map((list) => ({ kind: "same" as const, vehicles: list }));

    const dismissed = distinctPairs();
    const keys = [...byKey.keys()].filter((k) => k.length >= 6);
    const loose = keys.map(confusableKey);
    const index = new Map<string, number[]>();
    loose.forEach((key, i) => {
      const variants = new Set([key]);
      for (let c = 0; c < key.length; c++) variants.add(key.slice(0, c) + key.slice(c + 1));
      for (const variant of variants) {
        const list = index.get(variant);
        if (list) list.push(i);
        else index.set(variant, [i]);
      }
    });
    const pairs = new Set<string>();
    const similar: NearMatchGroup[] = [];
    for (const members of index.values()) {
      for (let x = 0; x < members.length; x++) {
        for (let y = x + 1; y < members.length; y++) {
          const [i, j] = members[x] < members[y] ? [members[x], members[y]] : [members[y], members[x]];
          const id = `${i}|${j}`;
          if (pairs.has(id)) continue;
          pairs.add(id);
          if (dismissed.has(pairId(keys[i], keys[j])) || !oneEditApart(loose[i], loose[j])) continue;
          similar.push({
            kind: "similar",
            vehicles: [...(byKey.get(keys[i]) ?? []), ...(byKey.get(keys[j]) ?? [])].sort(byBills),
          });
        }
      }
    }

    const ranked = (groups: NearMatchGroup[]) => groups.sort((a, b) => bills(b.vehicles) - bills(a.vehicles));
    const chosen = options.kind === "similar" ? ranked(similar) : options.kind === "same" ? ranked(same) : [...ranked(same), ...ranked(similar)];
    const offset = Math.max(0, options.offset ?? 0);
    const limit = Math.min(Math.max(1, options.limit ?? 50), 200);
    return { groups: chosen.slice(offset, offset + limit), total: chosen.length, total_same: same.length, total_similar: similar.length };
  },

  /** Records that these numbers are genuinely different vehicles, so the merge tool stops
   *  suggesting them. */
  markDistinct(vehicleNos: string[]): void {
    const keys = [...new Set(vehicleNos.map(vehicleKey))];
    const insert = db.prepare("INSERT OR IGNORE INTO vehicle_distinct_pairs (key_a, key_b) VALUES (?, ?)");
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const [a, b] = pairId(keys[i], keys[j]).split("|");
        insert.run(a, b);
      }
    }
  },

  /** Folds `merge` into `keep`: every bill, pending fuel entry, mileage entry, fleet card and
   *  order on a merged number moves to the kept one, then the merged numbers are removed from
   *  the master. The kept vehicle takes an owner/fleet card from a merged one only if it had none.
   *  One transaction — it all happens or none of it does. */
  merge(keep: string, merge: string[]): MergeResult {
    db.exec("BEGIN");
    try {
      const result = foldInto(keep, merge);
      db.exec("COMMIT");
      return result;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  },

  /** Merges every "same" group (one plate keyed with different spacing or case) into its number
   *  with the most bills, in one transaction. A group whose numbers sit on different customers'
   *  accounts is left for a person to decide. */
  mergeAllSame(): { groups: number; vehicles: number; bills: number; skipped_owner_conflicts: number } {
    const groups = sameGroups();
    const totals = { groups: 0, vehicles: 0, bills: 0, skipped_owner_conflicts: 0 };
    db.exec("BEGIN");
    try {
      for (const list of groups) {
        const owners = new Set(list.map((v) => v.customer_code).filter(Boolean));
        if (owners.size > 1) {
          totals.skipped_owner_conflicts++;
          continue;
        }
        const [keep, ...rest] = list;
        const result = foldInto(keep.vehicle_no, rest.map((v) => v.vehicle_no));
        totals.groups++;
        totals.vehicles += rest.length;
        totals.bills += result.bills;
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return totals;
  },
};

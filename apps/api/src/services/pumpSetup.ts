import { db } from "../db/client.js";
import { itemsRepo } from "../repositories/items.js";
import { pumpsRepo, type NozzleInput, type Pump } from "../repositories/pumps.js";

/** A layout the owner asked for that can't be created: the route answers with its status. */
export class SetupError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export interface LayoutNozzle {
  nozzle_no: string;
  item_code: string | null;
  opening_meter: number | null;
}

export interface LayoutPump {
  code: string;
  name: string;
  nozzles: LayoutNozzle[];
}

/** What's wrong with a nozzle as entered, or null. */
export function nozzleProblem(input: Partial<NozzleInput>): string | null {
  if (!input.nozzle_no || !String(input.nozzle_no).trim()) return "Nozzle number is required";
  if (!input.item_code || !itemsRepo.get(input.item_code)) return "Choose the fuel this nozzle dispenses";
  if (typeof input.opening_meter !== "number" || !Number.isFinite(input.opening_meter) || input.opening_meter < 0) {
    return "Opening meter reading must be a number, 0 or more";
  }
  return null;
}

const DIESEL = /diesel|\bhsd\b/i;
const PETROL = /petrol|\bms\b/i;

/** The station's best-selling item whose name looks like this fuel: sales over the 90 days before
 *  its latest bill, so an old, unused item code with the same name loses to the one in use. */
function bestFuel(pattern: RegExp, sold: Map<string, number>): { code: string; name: string } | null {
  const candidates = itemsRepo.list().filter((i) => pattern.test(i.name));
  candidates.sort((a, b) => (sold.get(b.code) ?? 0) - (sold.get(a.code) ?? 0) || a.code.localeCompare(b.code));
  return candidates[0] ? { code: candidates[0].code, name: candidates[0].name } : null;
}

/**
 * A starter layout for a station with no pumps yet, for the owner to edit before it's created:
 * a petrol pump, a diesel pump and a two-nozzle pump with both, using the station's own items.
 * Meter figures are left empty, since only the owner can read them off the pumps.
 */
export function suggestPumpLayout(): LayoutPump[] {
  const sold = new Map(
    (
      db
        .prepare(
          `SELECT bl.item_code, SUM(bl.qty) AS qty FROM bill_lines bl JOIN bills b ON b.bill_no = bl.bill_no
            WHERE b.status != 'cancelled' AND b.bill_date >= (SELECT date(MAX(bill_date), '-90 day') FROM bills)
            GROUP BY bl.item_code`,
        )
        .all() as { item_code: string; qty: number }[]
    ).map((r) => [r.item_code, r.qty]),
  );
  const petrol = bestFuel(PETROL, sold)?.code ?? null;
  const diesel = bestFuel(DIESEL, sold)?.code ?? null;
  const nozzle = (nozzle_no: string, item_code: string | null): LayoutNozzle => ({ nozzle_no, item_code, opening_meter: null });
  return [
    { code: "P1", name: "Pump 1", nozzles: [nozzle("1", petrol)] },
    { code: "P2", name: "Pump 2", nozzles: [nozzle("1", diesel)] },
    { code: "P3", name: "Pump 3", nozzles: [nozzle("1", petrol), nozzle("2", diesel)] },
  ];
}

/** Creates a whole layout of pumps and nozzles, all or nothing. */
export function createPumpLayout(input: unknown): Pump[] {
  if (!Array.isArray(input) || input.length === 0) throw new SetupError("Add at least one pump");
  if (input.length > 50) throw new SetupError("That's more pumps than a station has");

  const seen = new Set<string>();
  const pumps = (input as Partial<LayoutPump>[]).map((p, i) => {
    const code = typeof p.code === "string" ? p.code.trim() : "";
    const name = typeof p.name === "string" ? p.name.trim() : "";
    const label = name || code || `Pump ${i + 1}`;
    if (!code || !name) throw new SetupError(`${label}: code and name are required`);
    if (code.length > 10 || name.length > 40) throw new SetupError(`${label}: code is 10 characters at most, name 40`);
    if (seen.has(code.toLowerCase())) throw new SetupError(`Pump code ${code} is used twice`);
    seen.add(code.toLowerCase());
    if (pumpsRepo.get(code)) throw new SetupError(`Pump ${code} already exists`, 409);

    if (!Array.isArray(p.nozzles) || p.nozzles.length === 0) throw new SetupError(`${label}: add at least one nozzle`);
    const numbers = new Set<string>();
    const nozzles = p.nozzles.map((n) => {
      const nozzle = { nozzle_no: String(n.nozzle_no ?? "").trim(), item_code: n.item_code ?? "", opening_meter: n.opening_meter as number };
      const problem = nozzleProblem(nozzle);
      if (problem) throw new SetupError(`${label}, nozzle ${nozzle.nozzle_no || "?"}: ${problem}`);
      if (numbers.has(nozzle.nozzle_no.toLowerCase())) throw new SetupError(`${label}: nozzle ${nozzle.nozzle_no} is used twice`);
      numbers.add(nozzle.nozzle_no.toLowerCase());
      return nozzle;
    });
    return { code, name, nozzles };
  });

  db.exec("BEGIN");
  try {
    for (const p of pumps) {
      pumpsRepo.create({ code: p.code, name: p.name });
      for (const n of p.nozzles) pumpsRepo.createNozzle(p.code, n);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return pumps.map((p) => pumpsRepo.get(p.code) as Pump);
}

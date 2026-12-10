import { itemsRepo } from "../repositories/items.js";
import { readingShiftsRepo } from "../repositories/pumpReadings.js";
import { dipReadingsRepo, tanksRepo, type ChartPoint, type DipReading, type Tank, type TankInput } from "../repositories/tanks.js";
import { businessDateRepo } from "../repositories/businessDate.js";
import { discardPhoto, savePhoto } from "./pumpPhotos.js";
import { ReadingError } from "./pumpReadings.js";

const round2 = (n: number) => Math.round(n * 100) / 100;

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Litres at a dip, off a calibration chart: exact where the chart has the dip, otherwise a
 * straight line between the two points either side. A dip off the chart is refused rather than
 * guessed. Returns null for a tank with no chart.
 */
export function litresAtDip(chart: ChartPoint[], dipCm: number): number | null {
  if (chart.length === 0) return null;
  const points = [...chart].sort((a, b) => a.dip_cm - b.dip_cm);
  const first = points[0];
  const last = points[points.length - 1];
  if (dipCm < first.dip_cm || dipCm > last.dip_cm) {
    throw new ReadingError(`The dip ${dipCm} cm is off the tank's chart (${first.dip_cm} to ${last.dip_cm} cm). Check the dip.`);
  }
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.dip_cm === dipCm) return round2(p.litres);
    const next = points[i + 1];
    if (next && dipCm > p.dip_cm && dipCm < next.dip_cm) {
      return round2(p.litres + ((dipCm - p.dip_cm) * (next.litres - p.litres)) / (next.dip_cm - p.dip_cm));
    }
  }
  return round2(last.litres);
}

/** What's wrong with a tank as entered, or null. */
export function tankProblem(input: Partial<TankInput>, isNew: boolean): string | null {
  if (isNew) {
    const code = typeof input.code === "string" ? input.code.trim() : "";
    if (!code) return "Tank code is required";
    if (code.length > 10) return "Tank code is 10 characters at most";
  }
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) return "Tank name is required";
  if (name.length > 40) return "Tank name is 40 characters at most";
  if (!input.item_code || !itemsRepo.get(input.item_code)) return "Choose the fuel this tank holds";
  if (input.capacity_litres !== null && input.capacity_litres !== undefined) {
    if (!isNumber(input.capacity_litres) || input.capacity_litres <= 0) return "Capacity must be a number of litres above 0";
  }
  return null;
}

/**
 * A calibration chart as pasted: rows of "dip_cm litres". The dips must rise and the litres
 * must not fall, or a typing slip would turn into a wrong stock figure.
 */
export function cleanChart(input: unknown): ChartPoint[] {
  if (!Array.isArray(input)) throw new ReadingError("points must be a list");
  if (input.length > 2000) throw new ReadingError("A chart has 2,000 rows at most");
  const points = input.map((p, i) => {
    const point = (p ?? {}) as { dip_cm?: unknown; litres?: unknown };
    if (!isNumber(point.dip_cm) || !isNumber(point.litres) || point.dip_cm < 0 || point.litres < 0) {
      throw new ReadingError(`Row ${i + 1}: dip (cm) and litres must be numbers, 0 or more`);
    }
    return { dip_cm: round2(point.dip_cm), litres: round2(point.litres) };
  });
  points.sort((a, b) => a.dip_cm - b.dip_cm);
  for (let i = 1; i < points.length; i++) {
    if (points[i].dip_cm === points[i - 1].dip_cm) throw new ReadingError(`The dip ${points[i].dip_cm} cm is on the chart twice`);
    if (points[i].litres < points[i - 1].litres) {
      throw new ReadingError(`At ${points[i].dip_cm} cm the litres (${points[i].litres}) are less than at ${points[i - 1].dip_cm} cm`);
    }
  }
  if (points.length === 1) throw new ReadingError("A chart needs at least two rows");
  return points;
}

export interface RecordDipInput {
  tank_code: string;
  shift: string;
  dip_cm?: number | null;
  litres?: number | null;
  notes?: string;
  photo?: string | null;
}

/**
 * Takes a tank dip on the running business date. A tank with a chart takes the dip in cm and
 * the chart gives the litres; one without takes litres (the dip in cm may be noted too). The
 * photo is optional: a dip rod is hard to photograph. One live dip per tank per shift per day.
 */
export function recordDip(input: RecordDipInput, userId: string): DipReading {
  const tank = typeof input.tank_code === "string" ? tanksRepo.get(input.tank_code) : undefined;
  if (!tank) throw new ReadingError("Choose a tank");
  if (tank.active !== 1) throw new ReadingError("That tank is not in use");

  const shift = typeof input.shift === "string" ? input.shift.trim() : "";
  if (!readingShiftsRepo.list().includes(shift)) throw new ReadingError("Choose a shift");

  const dipCm = input.dip_cm === null || input.dip_cm === undefined ? null : input.dip_cm;
  if (dipCm !== null && (!isNumber(dipCm) || dipCm < 0)) throw new ReadingError("The dip must be a number of cm, 0 or more");

  let litres: number;
  if (tank.chart_points > 0) {
    if (dipCm === null) throw new ReadingError("Enter the dip in cm");
    litres = litresAtDip(tanksRepo.chart(tank.code), round2(dipCm)) as number;
  } else {
    if (!isNumber(input.litres) || input.litres < 0) throw new ReadingError("Enter the litres in the tank");
    litres = round2(input.litres);
  }
  if (tank.capacity_litres !== null && litres > tank.capacity_litres) {
    throw new ReadingError(`${litres.toFixed(2)} L is more than the tank holds (${tank.capacity_litres} L). Check the dip.`);
  }

  const date = businessDateRepo.get();
  if (dipReadingsRepo.hasLiveReading(tank.code, date, shift)) {
    throw new ReadingError(`${tank.name} already has a ${shift} dip for ${date}. Void it first to enter it again.`, 409);
  }

  const notes = typeof input.notes === "string" && input.notes.trim() ? input.notes.trim().slice(0, 500) : null;
  let photo: { file: string; bytes: number } | null = null;
  if (typeof input.photo === "string" && input.photo) {
    try {
      photo = savePhoto(input.photo, date);
    } catch (err) {
      throw new ReadingError((err as Error).message);
    }
  }

  try {
    return dipReadingsRepo.create({
      tank_code: tank.code,
      item_code: tank.item_code,
      business_date: date,
      shift,
      dip_cm: dipCm === null ? null : round2(dipCm),
      litres,
      photo_file: photo?.file ?? null,
      photo_bytes: photo?.bytes ?? null,
      notes,
      entered_by: userId,
    });
  } catch (err) {
    if (photo) discardPhoto(photo.file);
    throw err;
  }
}

/** Voids a wrong dip so it can be taken again. Counter staff and above may void any; an
 *  attendant only their own, on the running business date. */
export function voidDip(id: number, user: { sub: string; role: string }, reason: string): DipReading {
  const dip = dipReadingsRepo.get(id);
  if (!dip) throw new ReadingError("Dip reading not found", 404);
  if (dip.status !== "active") throw new ReadingError("This dip reading is already void");
  if (user.role === "field_operator" && (dip.entered_by !== user.sub || dip.business_date !== businessDateRepo.get())) {
    throw new ReadingError("You can only void your own dips from today. Ask the cashier or owner.", 403);
  }
  const why = typeof reason === "string" ? reason.trim() : "";
  if (!why) throw new ReadingError("Give a reason for voiding the dip");
  return dipReadingsRepo.void(id, user.sub, why.slice(0, 300)) as DipReading;
}

/** Active tanks for the entry screen, with the chart for those that have one so the phone can
 *  show litres as the dip is typed. */
export function tanksForEntry(): (Tank & { chart: ChartPoint[] })[] {
  return tanksRepo
    .list()
    .filter((t) => t.active === 1)
    .map((t) => ({ ...t, chart: t.chart_points > 0 ? tanksRepo.chart(t.code) : [] }));
}

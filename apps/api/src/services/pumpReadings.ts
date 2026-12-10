import { pumpsRepo } from "../repositories/pumps.js";
import { pumpReadingsRepo, readingShiftsRepo, type PumpReading, type ReadingShift } from "../repositories/pumpReadings.js";
import { businessDateRepo } from "../repositories/businessDate.js";
import { shiftsRepo } from "../repositories/shifts.js";
import { tenantsRepo } from "../repositories/tenants.js";
import { discardPhoto, savePhoto } from "./pumpPhotos.js";
import { tanksForEntry } from "./dipReadings.js";
import { dipReadingsRepo } from "../repositories/tanks.js";

/** A rule the reading broke: the route answers 400 with its message. */
export class ReadingError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export interface RecordReadingInput {
  nozzle_id: number;
  shift: string;
  closing_reading: number;
  testing_litres?: number;
  notes?: string;
  photo: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** What the entry screen opens with: the station, the running business date, its shifts, the
 *  active pumps with their active nozzles, and the active tanks. */
export function readingContext() {
  const nozzles = pumpsRepo.listNozzles().filter((n) => n.active === 1);
  return {
    station_name: tenantsRepo.get().name,
    business_date: businessDateRepo.get(),
    shifts: readingShiftsRepo.list(),
    shift_times: readingShiftsRepo.listWithTimes(),
    tanks: tanksForEntry(),
    pumps: pumpsRepo
      .list()
      .filter((p) => p.active === 1)
      .map((p) => ({ ...p, nozzles: nozzles.filter((n) => n.pump_code === p.code) }))
      .filter((p) => p.nozzles.length > 0),
  };
}

/**
 * Takes a closing meter reading on the running business date. It opens where the nozzle's last
 * live reading closed (or at its set-up meter), litres are closing - opening - test litres, and the
 * amount is litres at the fuel's current tax-inclusive retail rate. One live reading per nozzle per
 * shift per day. The photo is required: it's how the owner checks the figure from elsewhere.
 */
export function recordReading(input: RecordReadingInput, userId: string): PumpReading {
  const nozzle = isNumber(input.nozzle_id) ? pumpsRepo.getNozzle(input.nozzle_id) : undefined;
  if (!nozzle) throw new ReadingError("Choose a pump and nozzle");
  const pump = pumpsRepo.get(nozzle.pump_code);
  if (!pump || pump.active !== 1 || nozzle.active !== 1) throw new ReadingError("That pump or nozzle is not in use");

  const shift = typeof input.shift === "string" ? input.shift.trim() : "";
  if (!readingShiftsRepo.list().includes(shift)) throw new ReadingError("Choose a shift");

  if (!isNumber(input.closing_reading) || input.closing_reading < 0) {
    throw new ReadingError("Enter the closing meter reading");
  }
  const testing = input.testing_litres ?? 0;
  if (!isNumber(testing) || testing < 0) throw new ReadingError("Test litres can't be negative");

  const opening = nozzle.next_opening;
  const closing = round2(input.closing_reading);
  if (closing < opening) {
    throw new ReadingError(
      `The closing reading ${closing.toFixed(2)} is below the opening ${opening.toFixed(2)}. Check the meter, or ask the owner if the meter was reset or replaced.`,
    );
  }
  const litres = round2(closing - opening - testing);
  if (litres < 0) throw new ReadingError("Test litres are more than the litres the meter shows");

  const date = businessDateRepo.get();
  if (pumpReadingsRepo.hasLiveReading(nozzle.id, date, shift)) {
    throw new ReadingError(
      `${pump.name} nozzle ${nozzle.nozzle_no} already has a ${shift} reading for ${date}. Void it first to enter it again.`,
      409,
    );
  }

  const notes = typeof input.notes === "string" && input.notes.trim() ? input.notes.trim().slice(0, 500) : null;
  let photo;
  try {
    photo = savePhoto(input.photo, date);
  } catch (err) {
    throw new ReadingError((err as Error).message);
  }

  try {
    return pumpReadingsRepo.create({
      nozzle_id: nozzle.id,
      pump_code: pump.code,
      item_code: nozzle.item_code,
      business_date: date,
      shift,
      opening_reading: opening,
      closing_reading: closing,
      testing_litres: round2(testing),
      litres,
      rate: nozzle.rate,
      amount: round2(litres * nozzle.rate),
      photo_file: photo.file,
      photo_bytes: photo.bytes,
      notes,
      cash_shift_id: shiftsRepo.getOpenForUser(userId)?.id ?? null,
      entered_by: userId,
    });
  } catch (err) {
    discardPhoto(photo.file);
    throw err;
  }
}

/**
 * Voids a wrong reading so it can be taken again. Only the newest live reading on a nozzle can go,
 * since the next one opened at its closing. Staff at the counter and above may void any; an
 * attendant only their own, on the running business date.
 */
export function voidReading(id: number, user: { sub: string; role: string }, reason: string): PumpReading {
  const reading = pumpReadingsRepo.get(id);
  if (!reading) throw new ReadingError("Reading not found", 404);
  if (reading.status !== "active") throw new ReadingError("This reading is already void");
  if (!reading.is_latest) {
    throw new ReadingError("Only the newest reading on a nozzle can be voided. Void the later readings first.");
  }
  if (user.role === "field_operator" && (reading.entered_by !== user.sub || reading.business_date !== businessDateRepo.get())) {
    throw new ReadingError("You can only void your own readings from today. Ask the cashier or owner.", 403);
  }
  const why = typeof reason === "string" ? reason.trim() : "";
  if (!why) throw new ReadingError("Give a reason for voiding the reading");
  return pumpReadingsRepo.void(id, user.sub, why.slice(0, 300)) as PumpReading;
}

export function readingDay(date: string) {
  return {
    business_date: date,
    readings: pumpReadingsRepo.listForDate(date),
    dips: dipReadingsRepo.listForDate(date),
    reconciliation: pumpReadingsRepo.reconciliation(date),
    missing: pumpReadingsRepo.missing(date, readingShiftsRepo.list()),
  };
}

/** The shifts as Settings sends them: names in order, each with an optional start time. Plain
 *  names (older screens) keep the times already set for those names. */
export function replaceReadingShifts(input: unknown): ReadingShift[] {
  if (!Array.isArray(input)) throw new ReadingError("shifts must be a list");
  const existing = new Map(readingShiftsRepo.listWithTimes().map((s) => [s.name, s.start_time]));
  const cleaned = input
    .map((s) => {
      if (typeof s === "string") return { name: s.trim(), start_time: existing.get(s.trim()) ?? null, given: false };
      const entry = (s ?? {}) as { name?: unknown; start_time?: unknown };
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      const time = typeof entry.start_time === "string" ? entry.start_time.trim() : "";
      return { name, start_time: time || null, given: true };
    })
    .filter((s) => s.name);
  if (cleaned.length === 0) throw new ReadingError("Keep at least one shift");
  if (cleaned.some((s) => s.name.length > 30)) throw new ReadingError("Shift names are 30 characters at most");
  if (new Set(cleaned.map((s) => s.name.toLowerCase())).size !== cleaned.length) throw new ReadingError("Shift names must differ");
  for (const s of cleaned) {
    if (s.start_time !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.start_time)) {
      throw new ReadingError(`${s.name}: start time must be HH:MM, for example 06:00`);
    }
  }
  const times = cleaned.map((s) => s.start_time).filter((t): t is string => t !== null);
  if (new Set(times).size !== times.length) throw new ReadingError("Two shifts can't start at the same time");
  return readingShiftsRepo.replace(cleaned.map(({ name, start_time }) => ({ name, start_time })));
}

import { pumpsRepo } from "../repositories/pumps.js";
import { pumpReadingsRepo, readingShiftsRepo, type PumpReading } from "../repositories/pumpReadings.js";
import { businessDateRepo } from "../repositories/businessDate.js";
import { shiftsRepo } from "../repositories/shifts.js";
import { tenantsRepo } from "../repositories/tenants.js";
import { discardPhoto, savePhoto } from "./pumpPhotos.js";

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

/** What the entry screen opens with: the station, the running business date, its shifts, and the
 *  active pumps with their active nozzles. */
export function readingContext() {
  const nozzles = pumpsRepo.listNozzles().filter((n) => n.active === 1);
  return {
    station_name: tenantsRepo.get().name,
    business_date: businessDateRepo.get(),
    shifts: readingShiftsRepo.list(),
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
    reconciliation: pumpReadingsRepo.reconciliation(date),
    missing: pumpReadingsRepo.missing(date, readingShiftsRepo.list()),
  };
}

export function replaceReadingShifts(names: unknown): string[] {
  if (!Array.isArray(names)) throw new ReadingError("shifts must be a list of names");
  const cleaned = names.map((n) => (typeof n === "string" ? n.trim() : "")).filter(Boolean);
  if (cleaned.length === 0) throw new ReadingError("Keep at least one shift");
  if (cleaned.some((n) => n.length > 30)) throw new ReadingError("Shift names are 30 characters at most");
  if (new Set(cleaned.map((n) => n.toLowerCase())).size !== cleaned.length) throw new ReadingError("Shift names must differ");
  return readingShiftsRepo.replace(cleaned);
}

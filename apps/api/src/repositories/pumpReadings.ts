import { db } from "../db/client.js";

export interface PumpReading {
  id: number;
  nozzle_id: number;
  nozzle_no: string;
  pump_code: string;
  pump_name: string;
  item_code: string;
  item_name: string;
  business_date: string;
  shift: string;
  opening_reading: number;
  closing_reading: number;
  testing_litres: number;
  litres: number;
  rate: number;
  amount: number;
  photo_bytes: number;
  notes: string | null;
  entered_by: string;
  entered_by_name: string | null;
  entered_at: string;
  status: "active" | "void";
  voided_by: string | null;
  voided_at: string | null;
  void_reason: string | null;
  is_latest: boolean;
}

export interface NewPumpReading {
  nozzle_id: number;
  pump_code: string;
  item_code: string;
  business_date: string;
  shift: string;
  opening_reading: number;
  closing_reading: number;
  testing_litres: number;
  litres: number;
  rate: number;
  amount: number;
  photo_file: string;
  photo_bytes: number;
  notes: string | null;
  cash_shift_id: number | null;
  entered_by: string;
}

export interface ReconciliationRow {
  item_code: string;
  item_name: string;
  meter_litres: number;
  meter_amount: number;
  billed_litres: number;
  billed_amount: number;
  unbilled_litres: number;
  unbilled_amount: number;
}

const READING_SELECT = `
  SELECT r.id, r.nozzle_id, n.nozzle_no, r.pump_code, p.name AS pump_name, r.item_code, i.name AS item_name,
         r.business_date, r.shift, r.opening_reading, r.closing_reading, r.testing_litres, r.litres, r.rate,
         r.amount, r.photo_bytes, r.notes, r.entered_by, u.name AS entered_by_name, r.entered_at, r.status,
         r.voided_by, r.voided_at, r.void_reason,
         (r.status = 'active' AND r.id = (SELECT MAX(l.id) FROM pump_readings l
                                           WHERE l.nozzle_id = r.nozzle_id AND l.status = 'active')) AS is_latest
    FROM pump_readings r
    JOIN pump_nozzles n ON n.id = r.nozzle_id
    JOIN pumps p ON p.code = r.pump_code
    JOIN items i ON i.code = r.item_code
    LEFT JOIN users u ON u.user_id = r.entered_by`;

function shape(row: Record<string, unknown> | undefined): PumpReading | undefined {
  return row ? ({ ...row, is_latest: row.is_latest === 1 } as unknown as PumpReading) : undefined;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface ReadingShift {
  name: string;
  /** 'HH:MM' in station time, or null when not set. */
  start_time: string | null;
}

export const readingShiftsRepo = {
  list(): string[] {
    return readingShiftsRepo.listWithTimes().map((s) => s.name);
  },

  listWithTimes(): ReadingShift[] {
    return db.prepare("SELECT name, start_time FROM reading_shifts ORDER BY sort_order, name").all() as unknown as ReadingShift[];
  },

  replace(shifts: ReadingShift[]): ReadingShift[] {
    db.exec("BEGIN");
    try {
      db.exec("DELETE FROM reading_shifts");
      const insert = db.prepare("INSERT INTO reading_shifts (name, sort_order, start_time) VALUES (?, ?, ?)");
      shifts.forEach((s, i) => insert.run(s.name, i + 1, s.start_time));
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return readingShiftsRepo.listWithTimes();
  },
};

export const pumpReadingsRepo = {
  get(id: number): PumpReading | undefined {
    return shape(db.prepare(`${READING_SELECT} WHERE r.id = ?`).get(id) as Record<string, unknown> | undefined);
  },

  photoFile(id: number): string | undefined {
    return (db.prepare("SELECT photo_file FROM pump_readings WHERE id = ?").get(id) as { photo_file: string } | undefined)
      ?.photo_file;
  },

  /** A business date's readings, live and voided, in pump/nozzle order then as they were taken. */
  listForDate(date: string): PumpReading[] {
    return (
      db
        .prepare(`${READING_SELECT} WHERE r.business_date = ? ORDER BY r.pump_code, n.nozzle_no, r.id`)
        .all(date) as Record<string, unknown>[]
    ).map((row) => shape(row) as PumpReading);
  },

  hasLiveReading(nozzleId: number, date: string, shift: string): boolean {
    return (
      db
        .prepare(
          "SELECT 1 FROM pump_readings WHERE nozzle_id = ? AND business_date = ? AND shift = ? AND status = 'active'",
        )
        .get(nozzleId, date, shift) !== undefined
    );
  },

  create(input: NewPumpReading): PumpReading {
    const result = db
      .prepare(
        `INSERT INTO pump_readings (nozzle_id, pump_code, item_code, business_date, shift, opening_reading,
           closing_reading, testing_litres, litres, rate, amount, photo_file, photo_bytes, notes, cash_shift_id, entered_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.nozzle_id,
        input.pump_code,
        input.item_code,
        input.business_date,
        input.shift,
        input.opening_reading,
        input.closing_reading,
        input.testing_litres,
        input.litres,
        input.rate,
        input.amount,
        input.photo_file,
        input.photo_bytes,
        input.notes,
        input.cash_shift_id,
        input.entered_by,
      );
    return pumpReadingsRepo.get(Number(result.lastInsertRowid)) as PumpReading;
  },

  void(id: number, userId: string, reason: string): PumpReading | undefined {
    db.prepare(
      "UPDATE pump_readings SET status = 'void', voided_by = ?, voided_at = datetime('now'), void_reason = ? WHERE id = ?",
    ).run(userId, reason, id);
    return pumpReadingsRepo.get(id);
  },

  /** Each fuel's meter sales on a business date against what was billed for it that day. A fuel
   *  shows if a nozzle dispenses it or it has meter sales. Cancelled bills don't count. */
  reconciliation(date: string): ReconciliationRow[] {
    const rows = db
      .prepare(
        `WITH fuels AS (
           SELECT item_code FROM pump_nozzles
           UNION SELECT item_code FROM pump_readings WHERE business_date = ?
         ),
         meter AS (
           SELECT item_code, SUM(litres) AS litres, SUM(amount) AS amount FROM pump_readings
            WHERE business_date = ? AND status = 'active' GROUP BY item_code
         ),
         billed AS (
           SELECT bl.item_code, SUM(bl.qty) AS litres, SUM(bl.amount) AS amount
             FROM bill_lines bl JOIN bills b ON b.bill_no = bl.bill_no
            WHERE b.status != 'cancelled' AND date(b.bill_date) = ?
              AND bl.item_code IN (SELECT item_code FROM fuels)
            GROUP BY bl.item_code
         )
         SELECT f.item_code, i.name AS item_name,
                COALESCE(m.litres, 0) AS meter_litres, COALESCE(m.amount, 0) AS meter_amount,
                COALESCE(bd.litres, 0) AS billed_litres, COALESCE(bd.amount, 0) AS billed_amount
           FROM fuels f JOIN items i ON i.code = f.item_code
           LEFT JOIN meter m ON m.item_code = f.item_code
           LEFT JOIN billed bd ON bd.item_code = f.item_code
          ORDER BY f.item_code`,
      )
      .all(date, date, date) as unknown as Omit<ReconciliationRow, "unbilled_litres" | "unbilled_amount">[];
    return rows.map((r) => ({
      ...r,
      meter_litres: round2(r.meter_litres),
      meter_amount: round2(r.meter_amount),
      billed_litres: round2(r.billed_litres),
      billed_amount: round2(r.billed_amount),
      unbilled_litres: round2(r.meter_litres - r.billed_litres),
      unbilled_amount: round2(r.meter_amount - r.billed_amount),
    }));
  },

  /** Active nozzles on active pumps with no live reading for each shift of a business date. */
  missing(date: string, shifts: string[]): { shift: string; nozzles: { nozzle_id: number; pump_name: string; nozzle_no: string }[] }[] {
    const nozzles = db
      .prepare(
        `SELECT n.id AS nozzle_id, p.name AS pump_name, n.nozzle_no FROM pump_nozzles n
           JOIN pumps p ON p.code = n.pump_code
          WHERE n.active = 1 AND p.active = 1 ORDER BY n.pump_code, n.nozzle_no`,
      )
      .all() as { nozzle_id: number; pump_name: string; nozzle_no: string }[];
    const read = new Set(
      (
        db
          .prepare("SELECT nozzle_id, shift FROM pump_readings WHERE business_date = ? AND status = 'active'")
          .all(date) as { nozzle_id: number; shift: string }[]
      ).map((r) => `${r.nozzle_id}|${r.shift}`),
    );
    return shifts
      .map((shift) => ({ shift, nozzles: nozzles.filter((n) => !read.has(`${n.nozzle_id}|${shift}`)) }))
      .filter((s) => s.nozzles.length > 0);
  },
};

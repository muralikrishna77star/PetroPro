import { db } from "../db/client.js";

export interface Tank {
  code: string;
  name: string;
  item_code: string;
  item_name: string;
  capacity_litres: number | null;
  active: number;
  /** How many points its calibration chart has: 0 means dips are taken in litres. */
  chart_points: number;
  /** The deepest dip on the chart, so a deeper one can be refused. */
  chart_max_cm: number | null;
}

export interface ChartPoint {
  dip_cm: number;
  litres: number;
}

export interface TankInput {
  code: string;
  name: string;
  item_code: string;
  capacity_litres: number | null;
  active?: boolean;
}

export interface DipReading {
  id: number;
  tank_code: string;
  tank_name: string;
  item_code: string;
  item_name: string;
  business_date: string;
  shift: string;
  dip_cm: number | null;
  litres: number;
  has_photo: boolean;
  notes: string | null;
  entered_by: string;
  entered_by_name: string | null;
  entered_at: string;
  status: "active" | "void";
  voided_by: string | null;
  voided_at: string | null;
  void_reason: string | null;
}

export interface NewDipReading {
  tank_code: string;
  item_code: string;
  business_date: string;
  shift: string;
  dip_cm: number | null;
  litres: number;
  photo_file: string | null;
  photo_bytes: number | null;
  notes: string | null;
  entered_by: string;
}

const TANK_SELECT = `
  SELECT t.code, t.name, t.item_code, i.name AS item_name, t.capacity_litres, t.active,
         (SELECT COUNT(*) FROM tank_chart c WHERE c.tank_code = t.code) AS chart_points,
         (SELECT MAX(c.dip_cm) FROM tank_chart c WHERE c.tank_code = t.code) AS chart_max_cm
    FROM tanks t JOIN items i ON i.code = t.item_code`;

const DIP_SELECT = `
  SELECT d.id, d.tank_code, t.name AS tank_name, d.item_code, i.name AS item_name, d.business_date, d.shift,
         d.dip_cm, d.litres, (d.photo_file IS NOT NULL) AS has_photo, d.notes, d.entered_by,
         u.name AS entered_by_name, d.entered_at, d.status, d.voided_by, d.voided_at, d.void_reason
    FROM dip_readings d
    JOIN tanks t ON t.code = d.tank_code
    JOIN items i ON i.code = d.item_code
    LEFT JOIN users u ON u.user_id = d.entered_by`;

function shapeDip(row: Record<string, unknown> | undefined): DipReading | undefined {
  return row ? ({ ...row, has_photo: row.has_photo === 1 } as unknown as DipReading) : undefined;
}

export const tanksRepo = {
  list(): Tank[] {
    return db.prepare(`${TANK_SELECT} ORDER BY t.code`).all() as unknown as Tank[];
  },

  get(code: string): Tank | undefined {
    return db.prepare(`${TANK_SELECT} WHERE t.code = ?`).get(code) as unknown as Tank | undefined;
  },

  create(input: TankInput): Tank {
    db.prepare("INSERT INTO tanks (code, name, item_code, capacity_litres, active) VALUES (?, ?, ?, ?, ?)").run(
      input.code,
      input.name,
      input.item_code,
      input.capacity_litres,
      input.active === false ? 0 : 1,
    );
    return tanksRepo.get(input.code) as Tank;
  },

  update(code: string, input: Omit<TankInput, "code">): Tank | undefined {
    db.prepare("UPDATE tanks SET name = ?, item_code = ?, capacity_litres = ?, active = ? WHERE code = ?").run(
      input.name,
      input.item_code,
      input.capacity_litres,
      input.active === false ? 0 : 1,
      code,
    );
    return tanksRepo.get(code);
  },

  chart(code: string): ChartPoint[] {
    return db
      .prepare("SELECT dip_cm, litres FROM tank_chart WHERE tank_code = ? ORDER BY dip_cm")
      .all(code) as unknown as ChartPoint[];
  },

  /** Replaces the whole chart at once: a chart is pasted in from the oil company's table. */
  replaceChart(code: string, points: ChartPoint[]): ChartPoint[] {
    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM tank_chart WHERE tank_code = ?").run(code);
      const insert = db.prepare("INSERT INTO tank_chart (tank_code, dip_cm, litres) VALUES (?, ?, ?)");
      for (const p of points) insert.run(code, p.dip_cm, p.litres);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return tanksRepo.chart(code);
  },
};

export const dipReadingsRepo = {
  get(id: number): DipReading | undefined {
    return shapeDip(db.prepare(`${DIP_SELECT} WHERE d.id = ?`).get(id) as Record<string, unknown> | undefined);
  },

  photoFile(id: number): string | undefined {
    return (
      db.prepare("SELECT photo_file FROM dip_readings WHERE id = ?").get(id) as { photo_file: string | null } | undefined
    )?.photo_file ?? undefined;
  },

  /** A business date's dips, live and voided, in tank order then as they were taken. */
  listForDate(date: string): DipReading[] {
    return (
      db.prepare(`${DIP_SELECT} WHERE d.business_date = ? ORDER BY d.tank_code, d.id`).all(date) as Record<string, unknown>[]
    ).map((row) => shapeDip(row) as DipReading);
  },

  hasLiveReading(tankCode: string, date: string, shift: string): boolean {
    return (
      db
        .prepare("SELECT 1 FROM dip_readings WHERE tank_code = ? AND business_date = ? AND shift = ? AND status = 'active'")
        .get(tankCode, date, shift) !== undefined
    );
  },

  create(input: NewDipReading): DipReading {
    const result = db
      .prepare(
        `INSERT INTO dip_readings (tank_code, item_code, business_date, shift, dip_cm, litres, photo_file, photo_bytes, notes, entered_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.tank_code,
        input.item_code,
        input.business_date,
        input.shift,
        input.dip_cm,
        input.litres,
        input.photo_file,
        input.photo_bytes,
        input.notes,
        input.entered_by,
      );
    return dipReadingsRepo.get(Number(result.lastInsertRowid)) as DipReading;
  },

  void(id: number, userId: string, reason: string): DipReading | undefined {
    db.prepare(
      "UPDATE dip_readings SET status = 'void', voided_by = ?, voided_at = datetime('now'), void_reason = ? WHERE id = ?",
    ).run(userId, reason, id);
    return dipReadingsRepo.get(id);
  },

  /**
   * Dip stock per fuel per date, for the stock day-book: each tank's last live dip that day (the
   * latest shift, then the latest entry), summed over the fuel's tanks. A fuel shows only when
   * every tank holding it that day has a dip, since a missing tank would understate the stock.
   */
  stockByItemDate(from: string, to: string, shiftOrder: string[]): Map<string, number> {
    const rows = db
      .prepare(
        `SELECT d.id, d.tank_code, d.item_code, d.business_date, d.shift, d.litres FROM dip_readings d
          WHERE d.status = 'active' AND d.business_date BETWEEN ? AND ? ORDER BY d.id`,
      )
      .all(from, to) as { id: number; tank_code: string; item_code: string; business_date: string; shift: string; litres: number }[];
    const rank = (shift: string) => {
      const i = shiftOrder.indexOf(shift);
      return i === -1 ? shiftOrder.length : i;
    };
    // The last dip per tank per date.
    const last = new Map<string, (typeof rows)[number]>();
    for (const r of rows) {
      const key = `${r.tank_code}|${r.business_date}`;
      const current = last.get(key);
      if (!current || rank(r.shift) > rank(current.shift) || (rank(r.shift) === rank(current.shift) && r.id > current.id)) {
        last.set(key, r);
      }
    }
    const tanksByItem = new Map<string, string[]>();
    for (const t of tanksRepo.list().filter((t) => t.active === 1)) {
      tanksByItem.set(t.item_code, [...(tanksByItem.get(t.item_code) ?? []), t.code]);
    }
    const totals = new Map<string, number>();
    const dates = new Set([...last.values()].map((r) => r.business_date));
    for (const date of dates) {
      for (const [item, tankCodes] of tanksByItem) {
        const dips = tankCodes.map((code) => last.get(`${code}|${date}`));
        if (dips.some((d) => !d)) continue;
        totals.set(`${item}|${date}`, Math.round(dips.reduce((sum, d) => sum + (d as { litres: number }).litres, 0) * 100) / 100);
      }
    }
    return totals;
  },
};

import { db } from "../db/client.js";

export interface Pump {
  code: string;
  name: string;
  active: number;
}

export interface PumpNozzle {
  id: number;
  pump_code: string;
  nozzle_no: string;
  item_code: string;
  item_name: string;
  opening_meter: number;
  active: number;
  next_opening: number;
  rate: number;
}

export interface NozzleInput {
  nozzle_no: string;
  item_code: string;
  opening_meter: number;
  active?: boolean;
}

/** A nozzle with its fuel's name and current rate, and where its next reading opens: the last
 *  live reading's closing, or the meter it was set up with if it has none. */
const NOZZLE_SELECT = `
  SELECT n.id, n.pump_code, n.nozzle_no, n.item_code, i.name AS item_name, n.opening_meter, n.active,
         COALESCE(
           (SELECT r.closing_reading FROM pump_readings r
             WHERE r.nozzle_id = n.id AND r.status = 'active' ORDER BY r.id DESC LIMIT 1),
           n.opening_meter) AS next_opening,
         i.price_retail AS rate
    FROM pump_nozzles n JOIN items i ON i.code = n.item_code`;

export const pumpsRepo = {
  list(): Pump[] {
    return db.prepare("SELECT code, name, active FROM pumps ORDER BY code").all() as unknown as Pump[];
  },

  get(code: string): Pump | undefined {
    return db.prepare("SELECT code, name, active FROM pumps WHERE code = ?").get(code) as Pump | undefined;
  },

  create(pump: { code: string; name: string }): Pump {
    db.prepare("INSERT INTO pumps (code, name) VALUES (?, ?)").run(pump.code, pump.name);
    return pumpsRepo.get(pump.code) as Pump;
  },

  update(code: string, changes: { name?: string; active?: boolean }): Pump | undefined {
    const current = pumpsRepo.get(code);
    if (!current) return undefined;
    db.prepare("UPDATE pumps SET name = ?, active = ? WHERE code = ?").run(
      changes.name ?? current.name,
      changes.active === undefined ? current.active : changes.active ? 1 : 0,
      code,
    );
    return pumpsRepo.get(code);
  },

  listNozzles(): PumpNozzle[] {
    return db
      .prepare(`${NOZZLE_SELECT} ORDER BY n.pump_code, n.nozzle_no`)
      .all() as unknown as PumpNozzle[];
  },

  getNozzle(id: number): PumpNozzle | undefined {
    return db.prepare(`${NOZZLE_SELECT} WHERE n.id = ?`).get(id) as PumpNozzle | undefined;
  },

  findNozzle(pumpCode: string, nozzleNo: string): PumpNozzle | undefined {
    return db
      .prepare(`${NOZZLE_SELECT} WHERE n.pump_code = ? AND n.nozzle_no = ?`)
      .get(pumpCode, nozzleNo) as PumpNozzle | undefined;
  },

  createNozzle(pumpCode: string, input: NozzleInput): PumpNozzle {
    const result = db
      .prepare("INSERT INTO pump_nozzles (pump_code, nozzle_no, item_code, opening_meter, active) VALUES (?, ?, ?, ?, ?)")
      .run(pumpCode, input.nozzle_no, input.item_code, input.opening_meter, input.active === false ? 0 : 1);
    return pumpsRepo.getNozzle(Number(result.lastInsertRowid)) as PumpNozzle;
  },

  updateNozzle(id: number, input: NozzleInput): PumpNozzle | undefined {
    db.prepare("UPDATE pump_nozzles SET nozzle_no = ?, item_code = ?, opening_meter = ?, active = ? WHERE id = ?").run(
      input.nozzle_no,
      input.item_code,
      input.opening_meter,
      input.active === false ? 0 : 1,
      id,
    );
    return pumpsRepo.getNozzle(id);
  },

  /** Live readings on a nozzle: once it has any, its set-up meter no longer decides anything. */
  nozzleReadingCount(id: number): number {
    return (
      db.prepare("SELECT COUNT(*) AS n FROM pump_readings WHERE nozzle_id = ? AND status = 'active'").get(id) as {
        n: number;
      }
    ).n;
  },
};

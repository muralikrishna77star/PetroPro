import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DB_PATH = ":memory:";
const photoDir = fs.mkdtempSync(path.join(os.tmpdir(), "petropro-mis-photos-"));
process.env.PUMP_PHOTO_DIR = photoDir;
const { db } = await import("../db/client.js");
const { buildApp } = await import("../app.js");
const { hashPassword } = await import("../services/auth.js");
const { itemsRepo } = await import("../repositories/items.js");
const { businessDateRepo } = await import("../repositories/businessDate.js");
const { createWalkInBill } = await import("../services/billing.js");
const { litresAtDip } = await import("../services/dipReadings.js");
const { shiftAt } = await import("../services/dailyMis.js");

const app = await buildApp();
app.log.level = "silent";
test.after(async () => {
  await app.close();
  fs.rmSync(photoDir, { recursive: true, force: true });
});

db.exec(`
  INSERT INTO users (user_id, name, password_hash, role) VALUES
    ('boss', 'Boss', '${hashPassword("boss-pass")}', 'owner'),
    ('ravi', 'Ravi', '${hashPassword("ravi-pass")}', 'operator'),
    ('anil', 'Anil', '${hashPassword("anil-pass")}', 'field_operator'),
    ('mani', 'Mani', '${hashPassword("mani-pass")}', 'field_operator');
`);
itemsRepo.create({ code: "DSL", name: "DIESEL", price_wholesale: 90, price_retail: 90, purchase_value: 85, tax_percent: 0 });
itemsRepo.create({ code: "PET", name: "PETROL", price_wholesale: 100, price_retail: 100, purchase_value: 95, tax_percent: 0 });
itemsRepo.create({ code: "OIL", name: "ENGINE OIL", price_wholesale: 400, price_retail: 400, purchase_value: 350, tax_percent: 18 });

async function login(user_id: string, password: string) {
  const res = await app.inject({ method: "POST", url: "/auth/login", payload: { user_id, password } });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().token as string;
}
const boss = await login("boss", "boss-pass");
const ravi = await login("ravi", "ravi-pass");
const anil = await login("anil", "anil-pass");
const mani = await login("mani", "mani-pass");
const call = (method: "GET" | "POST" | "PUT", url: string, token: string, payload?: unknown) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload: payload as never });

const PHOTO = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]).toString("base64")}`;
const today = businessDateRepo.get();

// P1 sells diesel, P2 petrol. Two reading shifts: Day from 06:00, Night from 18:00 (past midnight).
assert.equal((await call("POST", "/pumps", boss, { code: "P1", name: "Pump 1" })).statusCode, 201);
assert.equal((await call("POST", "/pumps", boss, { code: "P2", name: "Pump 2" })).statusCode, 201);
const p1 = (await call("POST", "/pumps/P1/nozzles", boss, { nozzle_no: "1", item_code: "DSL", opening_meter: 1000 })).json();
const p2 = (await call("POST", "/pumps/P2/nozzles", boss, { nozzle_no: "1", item_code: "PET", opening_meter: 5000 })).json();

/** A cash bill at a given station time. */
function billAt(time: string, item: string, qty: number, paymentType = "cash") {
  const { bill } = createWalkInBill({ cashierId: "ravi", paymentType, lines: [{ item_code: item, qty }] });
  db.prepare("UPDATE bills SET local_time = ? WHERE bill_no = ?").run(time, bill.bill_no);
  return bill;
}

test("shift times are HH:MM, can't clash, and put a time in the shift that started last", async () => {
  assert.equal((await call("PUT", "/pump-readings/shifts", ravi, { shifts: [{ name: "Day", start_time: "06:00" }] })).statusCode, 403);
  assert.equal((await call("PUT", "/pump-readings/shifts", boss, { shifts: [{ name: "Day", start_time: "6am" }] })).statusCode, 400);
  assert.equal(
    (await call("PUT", "/pump-readings/shifts", boss, { shifts: [{ name: "Day", start_time: "06:00" }, { name: "Night", start_time: "06:00" }] })).statusCode,
    400,
  );
  const res = await call("PUT", "/pump-readings/shifts", boss, {
    shifts: [{ name: "Day", start_time: "06:00" }, { name: "Night", start_time: "18:00" }],
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json().shifts, ["Day", "Night"]);

  const shifts = res.json().shift_times;
  assert.equal(shiftAt("06:00:00", shifts), "Day");
  assert.equal(shiftAt("17:59:59", shifts), "Day");
  assert.equal(shiftAt("18:00:00", shifts), "Night");
  assert.equal(shiftAt("02:30:00", shifts), "Night", "before the first start belongs to the shift running past midnight");
  // Plain names (older screens) keep the times already set.
  const again = await call("PUT", "/pump-readings/shifts", boss, { shifts: ["Day", "Night"] });
  assert.deepEqual(again.json().shift_times, shifts);
});

test("a calibration chart must rise; litres between two rows are interpolated, and off the chart is refused", async () => {
  assert.equal((await call("POST", "/tanks", ravi, { code: "T1", name: "Tank 1", item_code: "DSL" })).statusCode, 403);
  assert.equal((await call("POST", "/tanks", boss, { code: "T1", name: "Tank 1", item_code: "XXX" })).statusCode, 400);
  assert.equal((await call("POST", "/tanks", boss, { code: "T1", name: "Tank 1 - Diesel", item_code: "DSL", capacity_litres: 20000 })).statusCode, 201);
  assert.equal((await call("POST", "/tanks", boss, { code: "T1", name: "Again", item_code: "DSL" })).statusCode, 409);
  assert.equal((await call("POST", "/tanks", boss, { code: "T2", name: "Tank 2 - Petrol", item_code: "PET", capacity_litres: 15000 })).statusCode, 201);

  const falling = await call("PUT", "/tanks/T1/chart", boss, { points: [{ dip_cm: 0, litres: 0 }, { dip_cm: 10, litres: 500 }, { dip_cm: 20, litres: 400 }] });
  assert.equal(falling.statusCode, 400);
  const chart = await call("PUT", "/tanks/T1/chart", boss, {
    points: [{ dip_cm: 200, litres: 20000 }, { dip_cm: 0, litres: 0 }, { dip_cm: 100, litres: 9000 }],
  });
  assert.equal(chart.statusCode, 200, chart.body);
  assert.deepEqual(chart.json().map((p: { dip_cm: number }) => p.dip_cm), [0, 100, 200]);

  assert.equal(litresAtDip(chart.json(), 100), 9000);
  assert.equal(litresAtDip(chart.json(), 150), 14500);
  assert.equal(litresAtDip(chart.json(), 12.5), 1125);
  assert.throws(() => litresAtDip(chart.json(), 201), /off the tank's chart/);

  const tanks = (await call("GET", "/tanks", anil)).json();
  assert.deepEqual(tanks.map((t: { code: string; chart_points: number }) => [t.code, t.chart_points]), [["T1", 3], ["T2", 0]]);
});

test("a dip is in cm on a charted tank and in litres on one without; one per tank per shift", async () => {
  const ctx = (await call("GET", "/pump-readings/context", anil)).json();
  assert.deepEqual(ctx.tanks.map((t: { code: string; chart: unknown[] }) => [t.code, t.chart.length]), [["T1", 3], ["T2", 0]]);

  assert.equal((await call("POST", "/dip-readings", anil, { tank_code: "T1", shift: "Day", litres: 5000 })).statusCode, 400, "charted tank needs cm");
  const t1 = await call("POST", "/dip-readings", anil, { tank_code: "T1", shift: "Day", dip_cm: 150, photo: PHOTO });
  assert.equal(t1.statusCode, 201, t1.body);
  assert.equal(t1.json().litres, 14500);
  assert.equal(t1.json().has_photo, true);
  assert.equal((await call("POST", "/dip-readings", anil, { tank_code: "T1", shift: "Day", dip_cm: 140 })).statusCode, 409);

  assert.equal((await call("POST", "/dip-readings", anil, { tank_code: "T2", shift: "Day" })).statusCode, 400, "uncharted tank needs litres");
  assert.equal((await call("POST", "/dip-readings", anil, { tank_code: "T2", shift: "Day", litres: 16000 })).statusCode, 400, "over capacity");
  const t2 = await call("POST", "/dip-readings", anil, { tank_code: "T2", shift: "Day", litres: 8000 });
  assert.equal(t2.statusCode, 201, t2.body);
  assert.equal(t2.json().has_photo, false);

  // An attendant voids only their own; the cashier may void any.
  assert.equal((await call("POST", `/dip-readings/${t2.json().id}/void`, mani, { reason: "wrong" })).statusCode, 403);
  assert.equal((await call("POST", `/dip-readings/${t2.json().id}/void`, ravi, { reason: "" })).statusCode, 400);
  assert.equal((await call("POST", `/dip-readings/${t2.json().id}/void`, ravi, { reason: "typed 8000 for 7800" })).statusCode, 200);
  assert.equal((await call("POST", "/dip-readings", anil, { tank_code: "T2", shift: "Day", litres: 7800 })).statusCode, 201);

  assert.equal((await call("GET", `/dip-readings/${t1.json().id}/photo`, ravi)).statusCode, 200);
  const day = (await call("GET", `/pump-readings?date=${today}`, ravi)).json();
  assert.equal(day.dips.length, 3);
});

test("the Daily MIS splits bills by shift, and Auto Cash Sale bills only what the meters show unbilled", async () => {
  // Day: diesel meter 100 L (1 L test), petrol 50 L. Bills: 60 L diesel + 30 L petrol by day,
  // 20 L diesel at night (19:00), and an oil can by day.
  billAt("08:15:00", "DSL", 60);
  billAt("10:00:00", "PET", 30, "upi");
  billAt("11:00:00", "OIL", 1);
  billAt("19:00:00", "DSL", 20);

  for (const [nozzle, closing, test] of [[p1.id, 1101, 1], [p2.id, 5050, 0]]) {
    const res = await call("POST", "/pump-readings", anil, { nozzle_id: nozzle, shift: "Day", closing_reading: closing, testing_litres: test, photo: PHOTO });
    assert.equal(res.statusCode, 201, res.body);
  }

  assert.equal((await call("GET", "/daily-mis", anil)).statusCode, 403, "the MIS is for the counter");
  const res = await call("GET", `/daily-mis?date=${today}&shift=Day`, ravi);
  assert.equal(res.statusCode, 200, res.body);
  const mis = res.json();
  assert.deepEqual(
    mis.meter.map((r: { pump_code: string; opening: number; closing: number; testing: number; litres: number }) => [r.pump_code, r.opening, r.closing, r.testing, r.litres]),
    [["P1", 1000, 1101, 1, 100], ["P2", 5000, 5050, 0, 50]],
  );
  const fuel = (code: string) => mis.fuels.find((f: { item_code: string }) => f.item_code === code);
  assert.equal(fuel("DSL").billed_litres, 60, "the 19:00 bill is in Night");
  assert.equal(fuel("DSL").unbilled_litres, 40);
  assert.equal(fuel("PET").unbilled_litres, 20);
  assert.equal(mis.totals.meter_amount, 100 * 90 + 50 * 100);
  assert.equal(mis.totals.billed_amount, 60 * 90 + 30 * 100);
  assert.equal(mis.totals.difference, 40 * 90 + 20 * 100);
  assert.deepEqual(mis.sales.items.map((s: { item_code: string }) => s.item_code).sort(), ["DSL", "OIL", "PET"]);
  assert.deepEqual(mis.tanks.map((t: { tank_code: string; litres: number }) => [t.tank_code, t.litres]), [["T1", 14500], ["T2", 7800]]);
  assert.deepEqual(mis.auto_cash.plan, [
    {
      shift: "Day",
      unread: 0,
      fuels: [
        { item_code: "DSL", item_name: "DIESEL", litres: 40, rate: 90, amount: 3600 },
        { item_code: "PET", item_name: "PETROL", litres: 20, rate: 100, amount: 2000 },
      ],
    },
  ]);

  // Night has no readings yet: Auto Cash Sale won't guess.
  assert.equal((await call("POST", "/daily-mis/auto-cash-sale", ravi, { date: today, shift: "Night" })).statusCode, 400);
  assert.equal((await call("POST", "/daily-mis/auto-cash-sale", ravi, { date: "2001-01-01", shift: "Day" })).statusCode, 400);

  const made = await call("POST", "/daily-mis/auto-cash-sale", ravi, { date: today, shift: "Day" });
  assert.equal(made.statusCode, 201, made.body);
  assert.deepEqual(made.json().bills.map((b: { item_code: string; litres: number; amount: number }) => [b.item_code, b.litres, b.amount]), [
    ["DSL", 40, 3600],
    ["PET", 20, 2000],
  ]);

  const after = (await call("GET", `/daily-mis?date=${today}&shift=Day`, ravi)).json();
  assert.equal(after.totals.difference, 0, "the auto bills count in the shift they were made for, whatever the time");
  assert.equal(after.auto_cash_sales.length, 2);
  assert.deepEqual(after.auto_cash.plan[0].fuels, []);
  assert.equal((await call("POST", "/daily-mis/auto-cash-sale", ravi, { date: today, shift: "Day" })).statusCode, 400, "nothing left to bill");

  const whole = (await call("GET", `/daily-mis?date=${today}`, ravi)).json();
  assert.equal(whole.fuels.find((f: { item_code: string }) => f.item_code === "DSL").billed_litres, 120);

  const xlsx = await call("GET", `/daily-mis.xlsx?date=${today}&shift=Day`, ravi);
  assert.equal(xlsx.statusCode, 200);
  assert.match(String(xlsx.headers["content-type"]), /spreadsheetml/);
  assert.equal(xlsx.rawPayload.subarray(0, 2).toString(), "PK");
});

test("the stock day-book shows dip stock beside book stock once every tank of the fuel is dipped", async () => {
  const res = await call("GET", `/reports/stock?from=${today}&to=${today}`, boss);
  assert.equal(res.statusCode, 200, res.body);
  const row = (code: string) => res.json().find((r: { item_code: string }) => r.item_code === code);
  assert.equal(row("DSL").dip_stock, 14500);
  assert.equal(row("DSL").dip_variance, Math.round((14500 - row("DSL").closing) * 100) / 100);
  assert.equal(row("PET").dip_stock, 7800);
  assert.equal(row("OIL").dip_stock, null);
});

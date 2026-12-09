import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DB_PATH = ":memory:";
const photoDir = fs.mkdtempSync(path.join(os.tmpdir(), "petropro-pump-photos-"));
process.env.PUMP_PHOTO_DIR = photoDir;
const { db } = await import("../db/client.js");
const { buildApp } = await import("../app.js");
const { hashPassword } = await import("../services/auth.js");
const { itemsRepo } = await import("../repositories/items.js");
const { businessDateRepo } = await import("../repositories/businessDate.js");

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
  UPDATE tenants SET name = 'TEST FUELS' WHERE id = 1;
`);
itemsRepo.create({ code: "DSL", name: "DIESEL", price_wholesale: 90, price_retail: 90, purchase_value: 85, tax_percent: 0 });
itemsRepo.create({ code: "PET", name: "PETROL", price_wholesale: 100, price_retail: 100, purchase_value: 95, tax_percent: 0 });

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

/** Enough of a JPEG to pass the header check. */
const PHOTO = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]).toString("base64")}`;

// Pump 1 has one diesel nozzle; pump 2 has a diesel and a petrol nozzle.
assert.equal((await call("POST", "/pumps", boss, { code: "P1", name: "Pump 1" })).statusCode, 201);
assert.equal((await call("POST", "/pumps", boss, { code: "P2", name: "Pump 2" })).statusCode, 201);
const p1n1 = (await call("POST", "/pumps/P1/nozzles", boss, { nozzle_no: "1", item_code: "DSL", opening_meter: 1000 })).json();
const p2n1 = (await call("POST", "/pumps/P2/nozzles", boss, { nozzle_no: "1", item_code: "DSL", opening_meter: 500 })).json();
const p2n2 = (await call("POST", "/pumps/P2/nozzles", boss, { nozzle_no: "2", item_code: "PET", opening_meter: 2000 })).json();

test("nozzles are set up by the owner only, one number per pump, with a known fuel", async () => {
  assert.equal(p1n1.next_opening, 1000);
  assert.equal(p1n1.rate, 90);
  assert.equal((await call("POST", "/pumps/P1/nozzles", ravi, { nozzle_no: "2", item_code: "DSL", opening_meter: 0 })).statusCode, 403);
  assert.equal((await call("POST", "/pumps/P1/nozzles", boss, { nozzle_no: "1", item_code: "PET", opening_meter: 0 })).statusCode, 409);
  assert.equal((await call("POST", "/pumps/P1/nozzles", boss, { nozzle_no: "2", item_code: "XXX", opening_meter: 0 })).statusCode, 400);
  assert.equal((await call("POST", "/pumps/P1/nozzles", boss, { nozzle_no: "2", item_code: "DSL", opening_meter: -1 })).statusCode, 400);
});

test("the entry screen gets the station, business date, shifts and active pumps with their nozzles", async () => {
  const res = await call("GET", "/pump-readings/context", anil);
  assert.equal(res.statusCode, 200, res.body);
  const ctx = res.json();
  assert.equal(ctx.station_name, "TEST FUELS");
  assert.equal(ctx.business_date, businessDateRepo.get());
  assert.deepEqual(ctx.shifts, ["Shift 1", "Shift 2", "Shift 3"]);
  assert.deepEqual(
    ctx.pumps.map((p: { code: string; nozzles: { nozzle_no: string }[] }) => [p.code, p.nozzles.map((n) => n.nozzle_no)]),
    [["P1", ["1"]], ["P2", ["1", "2"]]],
  );
});

test("a reading works out litres and amount, keeps its photo, and chains to the next", async () => {
  const res = await call("POST", "/pump-readings", anil, {
    nozzle_id: p1n1.id,
    shift: "Shift 1",
    closing_reading: 1150.5,
    testing_litres: 5,
    photo: PHOTO,
  });
  assert.equal(res.statusCode, 201, res.body);
  const reading = res.json();
  assert.equal(reading.opening_reading, 1000);
  assert.equal(reading.closing_reading, 1150.5);
  assert.equal(reading.litres, 145.5);
  assert.equal(reading.rate, 90);
  assert.equal(reading.amount, 13095);
  assert.equal(reading.business_date, businessDateRepo.get());
  assert.equal(reading.entered_by_name, "Anil");
  assert.equal(reading.is_latest, true);

  const photo = await call("GET", `/pump-readings/${reading.id}/photo`, boss);
  assert.equal(photo.statusCode, 200);
  assert.equal(photo.headers["content-type"], "image/jpeg");
  assert.equal(photo.rawPayload.length, reading.photo_bytes);
  assert.equal((await app.inject({ method: "GET", url: `/pump-readings/${reading.id}/photo` })).statusCode, 401);

  // Same nozzle, same shift, same day: refused. The next shift opens where this one closed.
  const again = await call("POST", "/pump-readings", anil, { nozzle_id: p1n1.id, shift: "Shift 1", closing_reading: 1200, photo: PHOTO });
  assert.equal(again.statusCode, 409);
  const nozzles = (await call("GET", "/pumps/nozzles", anil)).json();
  assert.equal(nozzles.find((n: { id: number }) => n.id === p1n1.id).next_opening, 1150.5);
});

test("a reading is refused without a photo, below the opening, or on an unknown shift", async () => {
  const base = { nozzle_id: p2n1.id, shift: "Shift 1", closing_reading: 600, photo: PHOTO };
  assert.match((await call("POST", "/pump-readings", anil, { ...base, photo: undefined })).json().error, /photo/);
  assert.match((await call("POST", "/pump-readings", anil, { ...base, photo: "data:image/jpeg;base64,aGVsbG8=" })).json().error, /not a valid image/);
  assert.match((await call("POST", "/pump-readings", anil, { ...base, photo: "data:application/pdf;base64,aGVsbG8=" })).json().error, /JPEG/);
  assert.match((await call("POST", "/pump-readings", anil, { ...base, closing_reading: 499 })).json().error, /below the opening/);
  assert.match((await call("POST", "/pump-readings", anil, { ...base, testing_litres: 101 })).json().error, /Test litres/);
  assert.equal((await call("POST", "/pump-readings", anil, { ...base, shift: "Lunch" })).statusCode, 400);
  // Nothing refused left a photo behind.
  const files = fs.readdirSync(photoDir, { recursive: true }).filter((f) => String(f).includes("."));
  assert.equal(files.length, 1);
});

test("the day view sets meter sales against billed sales and lists unread nozzles", async () => {
  assert.equal((await call("POST", "/bills", ravi, { paymentType: "cash", lines: [{ item_code: "DSL", qty: 20 }] })).statusCode, 201);
  const res = await call("GET", "/pump-readings", ravi);
  assert.equal(res.statusCode, 200, res.body);
  const day = res.json();
  const diesel = day.reconciliation.find((r: { item_code: string }) => r.item_code === "DSL");
  assert.deepEqual(
    [diesel.meter_litres, diesel.meter_amount, diesel.billed_litres, diesel.billed_amount, diesel.unbilled_litres, diesel.unbilled_amount],
    [145.5, 13095, 20, 1800, 125.5, 11295],
  );
  const shift1 = day.missing.find((m: { shift: string }) => m.shift === "Shift 1");
  assert.deepEqual(shift1.nozzles.map((n: { nozzle_id: number }) => n.nozzle_id), [p2n1.id, p2n2.id]);
  assert.equal(day.missing.find((m: { shift: string }) => m.shift === "Shift 2").nozzles.length, 3);
});

test("only the newest reading on a nozzle can be voided, and an attendant only their own", async () => {
  const second = (
    await call("POST", "/pump-readings", mani, { nozzle_id: p1n1.id, shift: "Shift 2", closing_reading: 1300, photo: PHOTO })
  ).json();
  assert.equal(second.opening_reading, 1150.5);
  const first = (await call("GET", "/pump-readings", boss)).json().readings.find((r: { shift: string; nozzle_id: number }) => r.nozzle_id === p1n1.id && r.shift === "Shift 1");
  assert.equal(first.is_latest, false);

  assert.match((await call("POST", `/pump-readings/${first.id}/void`, boss, { reason: "typo" })).json().error, /newest/);
  assert.equal((await call("POST", `/pump-readings/${second.id}/void`, anil, { reason: "typo" })).statusCode, 403);
  assert.match((await call("POST", `/pump-readings/${second.id}/void`, mani, {})).json().error, /reason/);
  const voided = await call("POST", `/pump-readings/${second.id}/void`, mani, { reason: "wrong digit" });
  assert.equal(voided.statusCode, 200, voided.body);
  assert.equal(voided.json().status, "void");

  // Re-entered, it opens at the first reading's closing again.
  const redo = await call("POST", "/pump-readings", mani, { nozzle_id: p1n1.id, shift: "Shift 2", closing_reading: 1250, photo: PHOTO });
  assert.equal(redo.statusCode, 201, redo.body);
  assert.equal(redo.json().opening_reading, 1150.5);
  assert.equal(redo.json().litres, 99.5);
});

test("a nozzle's set-up meter is locked once it has readings, and a stopped pump takes none", async () => {
  const locked = await call("PUT", `/pumps/nozzles/${p1n1.id}`, boss, { nozzle_no: "1", item_code: "DSL", opening_meter: 5 });
  assert.match(locked.json().error, /already has readings/);
  const renamed = await call("PUT", `/pumps/nozzles/${p1n1.id}`, boss, { nozzle_no: "1A", item_code: "DSL", opening_meter: 1000 });
  assert.equal(renamed.statusCode, 200, renamed.body);

  assert.equal((await call("PUT", "/pumps/P2", boss, { active: false })).statusCode, 200);
  const ctx = (await call("GET", "/pump-readings/context", anil)).json();
  assert.deepEqual(ctx.pumps.map((p: { code: string }) => p.code), ["P1"]);
  const refused = await call("POST", "/pump-readings", anil, { nozzle_id: p2n2.id, shift: "Shift 1", closing_reading: 2100, photo: PHOTO });
  assert.match(refused.json().error, /not in use/);
  assert.equal((await call("PUT", "/pumps/P2", boss, { active: true })).statusCode, 200);
});

test("the owner sets the shift names; at least one, all different", async () => {
  assert.equal((await call("PUT", "/pump-readings/shifts", ravi, { shifts: ["Day"] })).statusCode, 403);
  assert.equal((await call("PUT", "/pump-readings/shifts", boss, { shifts: [] })).statusCode, 400);
  assert.equal((await call("PUT", "/pump-readings/shifts", boss, { shifts: ["Day", "day"] })).statusCode, 400);
  const res = await call("PUT", "/pump-readings/shifts", boss, { shifts: [" Day ", "Night"] });
  assert.deepEqual(res.json().shifts, ["Day", "Night"]);
  assert.deepEqual((await call("GET", "/pump-readings/context", anil)).json().shifts, ["Day", "Night"]);
});

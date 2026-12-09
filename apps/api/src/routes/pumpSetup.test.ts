import test from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("../db/client.js");
const { buildApp } = await import("../app.js");
const { hashPassword } = await import("../services/auth.js");
const { itemsRepo } = await import("../repositories/items.js");

const app = await buildApp();
app.log.level = "silent";
test.after(() => app.close());

db.exec(`
  INSERT INTO users (user_id, name, password_hash, role) VALUES
    ('boss', 'Boss', '${hashPassword("boss-pass")}', 'owner'),
    ('ravi', 'Ravi', '${hashPassword("ravi-pass")}', 'operator');
`);
// Each fuel twice, as imported stations have: an old item nobody bills any more and the one in use.
const item = (code: string, name: string) =>
  itemsRepo.create({ code, name, price_wholesale: 100, price_retail: 100, purchase_value: 90, tax_percent: 0 });
item("A01", "DIESEL");
item("A02", "UNIT-2 HSD");
item("B01", "PETROL");
item("B02", "MS PETROL");
item("OIL", "ENGINE OIL");

async function login(user_id: string, password: string) {
  const res = await app.inject({ method: "POST", url: "/auth/login", payload: { user_id, password } });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().token as string;
}
const boss = await login("boss", "boss-pass");
const ravi = await login("ravi", "ravi-pass");
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload: payload as never });

const layout = () => [
  { code: "P1", name: "Pump 1", nozzles: [{ nozzle_no: "1", item_code: "B02", opening_meter: 1000 }] },
  {
    code: "P2",
    name: "Pump 2",
    nozzles: [
      { nozzle_no: "1", item_code: "B02", opening_meter: 2000 },
      { nozzle_no: "2", item_code: "A02", opening_meter: 3000 },
    ],
  },
];

test("the starter layout uses the station's best-selling petrol and diesel, meters left blank", async () => {
  for (const code of ["A02", "B02"]) {
    assert.equal((await call("POST", "/bills", ravi, { paymentType: "cash", lines: [{ item_code: code, qty: 10 }] })).statusCode, 201);
  }
  assert.equal((await call("GET", "/pumps/template", ravi)).statusCode, 403);
  const res = await call("GET", "/pumps/template", boss);
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(
    res.json().map((p: { code: string; nozzles: { item_code: string; opening_meter: null }[] }) => [
      p.code,
      p.nozzles.map((n) => [n.item_code, n.opening_meter]),
    ]),
    [
      ["P1", [["B02", null]]],
      ["P2", [["A02", null]]],
      ["P3", [["B02", null], ["A02", null]]],
    ],
  );
});

test("a layout is created all or nothing, by the owner only", async () => {
  assert.equal((await call("POST", "/pumps/setup", ravi, { pumps: layout() })).statusCode, 403);

  // A blank meter on the last nozzle: nothing at all is created.
  const blank = layout();
  blank[1].nozzles[1].opening_meter = null as never;
  const refused = await call("POST", "/pumps/setup", boss, { pumps: blank });
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json().error, /Pump 2, nozzle 2: Opening meter/);
  assert.deepEqual((await call("GET", "/pumps", boss)).json(), []);

  const twice = layout();
  twice[1].code = "p1";
  assert.match((await call("POST", "/pumps/setup", boss, { pumps: twice })).json().error, /used twice/);

  const created = await call("POST", "/pumps/setup", boss, { pumps: layout() });
  assert.equal(created.statusCode, 201, created.body);
  const nozzles = (await call("GET", "/pumps/nozzles", boss)).json();
  assert.deepEqual(
    nozzles.map((n: { pump_code: string; nozzle_no: string; item_code: string; next_opening: number }) => [n.pump_code, n.nozzle_no, n.item_code, n.next_opening]),
    [["P1", "1", "B02", 1000], ["P2", "1", "B02", 2000], ["P2", "2", "A02", 3000]],
  );
  // The created layout is ordinary pumps and nozzles, edited like any other.
  assert.equal((await call("POST", "/pumps/setup", boss, { pumps: layout() })).statusCode, 409);
  const context = (await call("GET", "/pump-readings/context", ravi)).json();
  assert.deepEqual(context.pumps.map((p: { nozzles: unknown[] }) => p.nozzles.length), [1, 2]);
});

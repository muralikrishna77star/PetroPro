import test from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("../db/client.js");
const { buildApp } = await import("../app.js");
const { hashPassword } = await import("../services/auth.js");

const app = await buildApp();
app.log.level = "silent";
test.after(() => app.close());

db.exec(`
  INSERT INTO users (user_id, name, password_hash, role) VALUES
    ('root', 'Root', '${hashPassword("root-pass")}', 'super_admin'),
    ('boss', 'Station Owner', '${hashPassword("boss-pass")}', 'owner'),
    ('boss2', 'Second Owner', '${hashPassword("boss2-pass")}', 'owner'),
    ('pump', 'Attendant', '${hashPassword("pump-pass")}', 'field_operator'),
    ('desk', 'Cashier', '${hashPassword("desk-pass")}', 'operator');
`);

const login = (user_id: string, password: string) =>
  app.inject({ method: "POST", url: "/auth/login", payload: { user_id, password } });
const tokenFor = async (user_id: string, password: string) => (await login(user_id, password)).json().token as string;
const root = await tokenFor("root", "root-pass");
const boss = await tokenFor("boss", "boss-pass");
const call = (method: "GET" | "POST" | "PUT", url: string, token = boss, payload?: unknown) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload: payload as never });
const enc = (id: string) => (db.prepare("SELECT password_enc AS e FROM users WHERE user_id = ?").get(id) as { e: string | null }).e;

test("a reset is confirmed, signs the cashier out, and the new password can be looked up by Owner and Super Admin", async () => {
  const before = await call("GET", "/users/desk/password");
  assert.deepEqual(before.json(), { user_id: "desk", password: null }, "set before passwords were kept");

  const deskToken = await tokenFor("desk", "desk-pass");
  const reset = (await call("POST", "/users/desk/reset-password", boss, {})).json();
  assert.equal(reset.user_id, "desk");
  assert.equal(reset.signedOut, 1);
  assert.equal((await call("GET", "/customers", deskToken)).statusCode, 401);
  assert.equal((await login("desk", "desk-pass")).statusCode, 401);
  assert.equal((await login("desk", reset.temporaryPassword)).statusCode, 200);

  for (const token of [boss, root]) {
    const seen = await call("GET", "/users/desk/password", token);
    assert.equal(seen.json().password, reset.temporaryPassword);
    assert.equal(seen.headers["cache-control"], "no-store");
  }
  const looks = db.prepare("SELECT user_id FROM audit_logs WHERE action = 'view_user_password' AND entity_id = 'desk' ORDER BY user_id").all() as { user_id: string }[];
  assert.deepEqual(looks.map((l) => l.user_id), ["boss", "root"]);
  assert.equal(enc("desk")!.includes(reset.temporaryPassword), false, "stored encrypted");
});

test("a new cashier's password can be looked up at once", async () => {
  const created = await call("POST", "/users", boss, { user_id: "till", name: "Till", role: "operator" });
  assert.equal("password_enc" in created.json(), false);
  assert.equal((await call("GET", "/users/till/password")).json().password, created.json().temporaryPassword);
});

test("only Owner and Super Admin can look, and never at an Owner or Super Admin", async () => {
  const till = await tokenFor("till", (await call("GET", "/users/till/password")).json().password);
  assert.equal((await call("GET", "/users/till/password", till)).statusCode, 403);
  assert.equal((await app.inject({ method: "GET", url: "/users/till/password" })).statusCode, 401);
  assert.equal((await call("GET", "/users/nobody/password")).statusCode, 404);

  // root last: a reset signs the account out, its own included.
  for (const id of ["boss2", "root"]) {
    assert.equal((await call("POST", `/users/${id}/reset-password`, root, {})).statusCode, 200);
    assert.equal(enc(id), null, `${id}: no copy kept`);
  }
  for (const id of ["boss2", "root"]) assert.equal((await call("GET", `/users/${id}/password`)).statusCode, 403);
});

test("the owner can set a password of their choice, for cashiers and pump staff", async () => {
  const set = (id: string, password: unknown, token = boss) => call("POST", `/users/${id}/reset-password`, token, { password });
  for (const id of ["desk", "pump"]) {
    const changed = await set(id, "sunrise 42");
    assert.equal(changed.statusCode, 200, changed.body);
    assert.equal((await login(id, "sunrise 42")).statusCode, 200);
    assert.equal((await call("GET", `/users/${id}/password`)).json().password, "sunrise 42");
  }
  for (const bad of ["12345", " padded1", "", 123456, "x".repeat(65)]) assert.equal((await set("desk", bad)).statusCode, 400, String(bad));
  assert.equal((await login("desk", "sunrise 42")).statusCode, 200, "a refused change leaves the old password working");
  assert.equal((await set("root", "takeover1")).statusCode, 403, "an Owner can't set a Super Admin's");
  const desk = await tokenFor("desk", "sunrise 42");
  assert.equal((await set("pump", "takeover1", desk)).statusCode, 403);
});

test("promoting a cashier drops the copy for good, and no user response carries it", async () => {
  const promoted = await call("PUT", "/users/till", boss, { name: "Till", role: "owner" });
  assert.equal("password_enc" in promoted.json(), false);
  assert.equal(enc("till"), null);
  await call("PUT", "/users/till", boss, { name: "Till", role: "operator" });
  assert.equal((await call("GET", "/users/till/password")).json().password, null);

  const edited = await call("PUT", "/users/desk", boss, { name: "Desk", role: "operator" });
  assert.equal("password_enc" in edited.json(), false);
  assert.notEqual(enc("desk"), null, "a plain edit keeps it");
  assert.equal((await call("GET", "/users")).body.includes("password_enc"), false);
});

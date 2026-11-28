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
    ('desk', 'Cashier', '${hashPassword("desk-pass")}', 'operator');
`);

async function login(user_id: string, password: string) {
  const res = await app.inject({ method: "POST", url: "/auth/login", payload: { user_id, password } });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().token as string;
}
const owner = await login("boss", "boss-pass");
const call = (method: "GET" | "POST" | "PUT", url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${owner}` }, payload: payload as never });

test("an Owner can use everything that used to be Super Admin only, except Tech & Subscriptions", async () => {
  assert.equal((await call("GET", "/users")).statusCode, 200);
  assert.equal((await call("PUT", "/settings", { OFFLINEMODE: "YES" })).statusCode, 200);
  assert.equal((await call("GET", "/backup")).statusCode, 200);
  assert.equal((await call("GET", "/tech-dashboard")).statusCode, 403);
});

test("an Owner manages staff but can't create, promote to or change a Super Admin", async () => {
  const created = await call("POST", "/users", { user_id: "new1", name: "New Cashier", role: "operator" });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal((await call("POST", "/users", { user_id: "new2", name: "X", role: "super_admin" })).statusCode, 403);
  assert.equal((await call("PUT", "/users/desk", { name: "Cashier", role: "super_admin" })).statusCode, 403);
  assert.equal((await call("PUT", "/users/boss", { name: "Station Owner", role: "super_admin" })).statusCode, 403);
  assert.equal((await call("PUT", "/users/root", { name: "Root", role: "operator" })).statusCode, 403);
  assert.equal((await call("POST", "/users/root/reset-password", {})).statusCode, 403);
  assert.equal((await call("POST", "/users/root/deactivate", {})).statusCode, 403);
  assert.equal((await call("POST", "/users/desk/reset-password", {})).statusCode, 200);
});

import test from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("../db/client.js");
const { buildApp } = await import("../app.js");
const { customersRepo } = await import("../repositories/customers.js");
const { hashPassword } = await import("../services/auth.js");

const app = await buildApp();
app.log.level = "silent";
test.after(() => app.close());

db.exec(`
  INSERT INTO users (user_id, name, password_hash, role) VALUES
    ('boss', 'Station Owner', '${hashPassword("boss-pass")}', 'owner'),
    ('desk', 'Cashier', '${hashPassword("desk-pass")}', 'operator');
`);
const blank = { joined_on: null, address: null, print_name: null, phone: null, credit_limit: 0, service_charge: 0, tin_no: null, gst_no: null };
customersRepo.create({ code: "K12", name: "Kaveri Roadlines", email: null, ...blank });
customersRepo.create({ code: "M7", name: "Mehta Transport", email: "Accounts@Mehta.example", ...blank });
customersRepo.create({ code: "OLD", name: "Old Login", email: null, ...blank });
customersRepo.setPasswordHash("OLD", hashPassword("from-before"));

async function staff(user_id: string, password: string) {
  const res = await app.inject({ method: "POST", url: "/auth/login", payload: { user_id, password } });
  assert.equal(res.statusCode, 200, res.body);
  return res.json().token as string;
}
const owner = await staff("boss", "boss-pass");
const cashier = await staff("desk", "desk-pass");
const as = (token: string, method: "GET" | "POST", url: string, payload?: unknown) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload: payload as never });
const customerLogin = (payload: Record<string, string>) =>
  app.inject({ method: "POST", url: "/customer/auth/login", payload });

test("the owner sets a customer's password with no email, and the customer signs in with their code", async () => {
  const set = await as(owner, "POST", "/customers/K12/set-password", { password: "kaveri2026" });
  assert.equal(set.statusCode, 200, set.body);
  assert.equal(set.json().password, "kaveri2026");

  const res = await customerLogin({ login: "K12", password: "kaveri2026" });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().customer.code, "K12");
  // Any case, with stray spaces.
  assert.equal((await customerLogin({ login: " k12 ", password: "kaveri2026" })).statusCode, 200);
  assert.equal((await customerLogin({ login: "K12", password: "wrong" })).statusCode, 401);
  // The customer's own profile never carries the password.
  const me = await app.inject({ method: "GET", url: "/customer/me", headers: { authorization: `Bearer ${res.json().token}` } });
  assert.equal(JSON.stringify(me.json()).includes("kaveri2026"), false);
  assert.equal("password_enc" in me.json() || "password_hash" in me.json(), false);
});

test("a customer with an email can still sign in with it, in any case, and older pages' 'email' field works", async () => {
  await as(owner, "POST", "/customers/M7/set-password", { password: "mehta-pw" });
  assert.equal((await customerLogin({ login: "accounts@mehta.example", password: "mehta-pw" })).statusCode, 200);
  assert.equal((await customerLogin({ email: "Accounts@Mehta.example", password: "mehta-pw" })).statusCode, 200);
  assert.equal((await customerLogin({ login: "M7", password: "mehta-pw" })).statusCode, 200);
});

test("the owner can see the password again; a cashier can't; each look is audited", async () => {
  const seen = await as(owner, "GET", "/customers/K12/password");
  assert.equal(seen.statusCode, 200);
  assert.deepEqual(seen.json(), { code: "K12", set: true, password: "kaveri2026" });
  assert.equal(seen.headers["cache-control"], "no-store");
  assert.equal((await as(cashier, "GET", "/customers/K12/password")).statusCode, 403);
  assert.equal((await as(cashier, "POST", "/customers/K12/set-password", { password: "hijack" })).statusCode, 403);
  const views = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'view_customer_password' AND entity_id = 'K12'").get() as { n: number };
  assert.equal(views.n, 1);
  // Not readable in the database itself.
  const row = db.prepare("SELECT password_enc FROM customers WHERE code = 'K12'").get() as { password_enc: string };
  assert.equal(row.password_enc.includes("kaveri2026"), false);
});

test("a password set before this change shows as set but not viewable; no password shows as not set", async () => {
  assert.deepEqual((await as(owner, "GET", "/customers/OLD/password")).json(), { code: "OLD", set: true, password: null });
  const none = await as(owner, "GET", "/customers/M7X/password");
  assert.equal(none.statusCode, 404);
  customersRepo.create({ code: "NEW", name: "New", email: null, ...blank });
  assert.deepEqual((await as(owner, "GET", "/customers/NEW/password")).json(), { code: "NEW", set: false, password: null });
});

test("a blank password is generated; too-short ones are refused", async () => {
  const generated = await as(owner, "POST", "/customers/NEW/set-password", {});
  assert.equal(generated.statusCode, 200);
  assert.equal(generated.json().password.length, 12);
  assert.equal((await as(owner, "POST", "/customers/NEW/set-password", { password: "abc" })).statusCode, 400);
  assert.equal((await as(owner, "POST", "/customers/NEW/set-password", { password: " spaced " })).statusCode, 400);
});

test("five wrong passwords lock that customer's login for a while", async () => {
  await as(owner, "POST", "/customers/OLD/set-password", { password: "right-one" });
  for (let i = 0; i < 5; i++) assert.equal((await customerLogin({ login: "OLD", password: "nope" })).statusCode, 401);
  assert.equal((await customerLogin({ login: "OLD", password: "right-one" })).statusCode, 429);
});

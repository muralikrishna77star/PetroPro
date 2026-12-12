import test from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("../db/client.js");
const { applySuperAdminRecovery } = await import("./superAdminRecovery.js");

db.exec(`
  INSERT INTO users (user_id, name, password_hash, role, email, billing_only) VALUES
    ('MOHAN', 'PMK', 'x', 'operator', 'Owner.Person@Example.com', 1),
    ('desk', 'Desk', 'x', 'operator', NULL, 0),
    ('root', 'Root', 'x', 'super_admin', NULL, 0);
`);
const role = (id: string) => db.prepare("SELECT role, billing_only FROM users WHERE user_id = ?").get(id) as { role: string; billing_only: number };

test("matching accounts become Super Admin by e-mail (any case) or user id; others are untouched", () => {
  db.prepare("UPDATE users SET password_enc = 'copy'").run();
  const result = applySuperAdminRecovery(" owner.person@example.com , ROOT, nobody@example.com ");
  assert.deepEqual(result, { promoted: ["MOHAN"], alreadySuperAdmin: ["root"], unmatched: ["nobody@example.com"] });
  assert.deepEqual({ ...role("MOHAN") }, { role: "super_admin", billing_only: 0 });
  assert.equal(role("desk").role, "operator");
  const enc = (id: string) => (db.prepare("SELECT password_enc AS e FROM users WHERE user_id = ?").get(id) as { e: string | null }).e;
  assert.equal(enc("MOHAN"), null, "a Super Admin's password can't be looked up");
  assert.equal(enc("desk"), "copy");
  const audit = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'super_admin_recovery' AND entity_id = 'MOHAN'").get() as { n: number };
  assert.equal(audit.n, 1);
});

test("an empty setting does nothing", () => {
  assert.deepEqual(applySuperAdminRecovery(" , "), { promoted: [], alreadySuperAdmin: [], unmatched: [] });
});

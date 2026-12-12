import { db } from "../db/client.js";
import { auditLogsRepo } from "../repositories/auditLogs.js";

export interface RecoveryResult {
  /** User ids made Super Admin by this run. */
  promoted: string[];
  /** Entries that matched an account that was already an active Super Admin. */
  alreadySuperAdmin: string[];
  /** Entries that matched no account. */
  unmatched: string[];
}

/**
 * Break-glass recovery for a station locked out of its Super Admin role (e.g. after a Petbill
 * refresh made everyone an Operator). SUPER_ADMIN_RECOVERY on the API server — a Fly secret, so it
 * never sits in git — lists e-mail addresses or user ids, comma-separated; at startup each matching
 * staff account becomes an active Super Admin, recorded in the audit log.
 *
 * Only someone who can set the server's secrets can use it, which is already full control of the
 * deployment. Remove the secret once the account is back, so a later demotion isn't undone on the
 * next restart.
 */
export function applySuperAdminRecovery(setting: string): RecoveryResult {
  const result: RecoveryResult = { promoted: [], alreadySuperAdmin: [], unmatched: [] };
  const entries = [...new Set(setting.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean))];
  for (const entry of entries) {
    const users = db
      .prepare(
        entry.includes("@")
          ? "SELECT user_id, role, active FROM users WHERE lower(email) = ?"
          : "SELECT user_id, role, active FROM users WHERE lower(user_id) = ?",
      )
      .all(entry) as { user_id: string; role: string; active: number }[];
    if (users.length === 0) {
      result.unmatched.push(entry);
      continue;
    }
    for (const user of users) {
      if (user.role === "super_admin" && user.active) {
        result.alreadySuperAdmin.push(user.user_id);
        continue;
      }
      db.prepare("UPDATE users SET role = 'super_admin', active = 1, billing_only = 0, password_enc = NULL WHERE user_id = ?").run(user.user_id);
      auditLogsRepo.record({
        user_id: null,
        action: "super_admin_recovery",
        entity_type: "user",
        entity_id: user.user_id,
        details: { from: user.role, via: "SUPER_ADMIN_RECOVERY" },
      });
      result.promoted.push(user.user_id);
    }
  }
  return result;
}

import { db } from "../db/client.js";
import type { Role } from "@petropro/shared-types";

export type { Role };

export interface User {
  user_id: string;
  name: string;
  password_hash: string;
  /** The password itself, encrypted, for the owner to look up. Only for PASSWORD_VIEWABLE_ROLES. */
  password_enc: string | null;
  role: Role;
  active: number;
  created_at: string;
  email: string | null;
  google_sub: string | null;
  /** 1 for a cashier limited to the Billing screen. Only ever set on an operator. */
  billing_only: number;
}

/** Never carries the password hash, its encrypted copy or the Google id itself, only whether one is linked. */
export type PublicUser = Omit<User, "password_hash" | "password_enc" | "google_sub"> & { google_linked: number };

function toPublic(user: User): PublicUser {
  const { password_hash: _hash, password_enc: _enc, google_sub: googleSub, ...rest } = user;
  return { ...rest, google_linked: googleSub ? 1 : 0 };
}

/** Whose password the Owner and Super Admin can look up: cashiers and pump staff, never an Owner or
 *  Super Admin. Every write below keeps `password_enc` null for the other roles. */
export const PASSWORD_VIEWABLE_ROLES: readonly Role[] = ["operator", "field_operator"];
const VIEWABLE_SQL = PASSWORD_VIEWABLE_ROLES.map((r) => `'${r}'`).join(", ");

export const usersRepo = {
  list(): PublicUser[] {
    return db
      .prepare(
        "SELECT user_id, name, role, active, created_at, email, billing_only, (google_sub IS NOT NULL) AS google_linked FROM users ORDER BY user_id",
      )
      .all() as unknown as PublicUser[];
  },

  getById(userId: string): User | undefined {
    return db.prepare("SELECT * FROM users WHERE user_id = ?").get(userId) as User | undefined;
  },

  /** Used by Google SSO login (services/googleOAuth.ts) to find who a first sign-in links to. */
  getByEmail(email: string): User | undefined {
    return db.prepare("SELECT * FROM users WHERE email = ?").get(email) as User | undefined;
  },

  getByGoogleSub(googleSub: string): User | undefined {
    return db.prepare("SELECT * FROM users WHERE google_sub = ?").get(googleSub) as User | undefined;
  },

  /** Links a Google account to a user with none. Undefined if that couldn't happen, because the
   *  user was linked in the meantime or the Google account already belongs to someone. */
  linkGoogle(userId: string, googleSub: string): User | undefined {
    try {
      const { changes } = db
        .prepare("UPDATE users SET google_sub = ? WHERE user_id = ? AND google_sub IS NULL")
        .run(googleSub, userId);
      return changes === 1 ? usersRepo.getById(userId) : undefined;
    } catch {
      return undefined; // idx_users_google_sub: that Google account is on another user.
    }
  },

  /** True if there was a link to remove. */
  unlinkGoogle(userId: string): boolean {
    return db.prepare("UPDATE users SET google_sub = NULL WHERE user_id = ? AND google_sub IS NOT NULL").run(userId).changes === 1;
  },

  /** `password_enc` is the encrypted copy the owner can look up; it's dropped for a role that isn't viewable. */
  create(input: {
    user_id: string;
    name: string;
    password_hash: string;
    password_enc?: string | null;
    role: Role;
    email?: string | null;
    billing_only?: boolean;
  }): PublicUser {
    const billingOnly = input.billing_only && input.role === "operator" ? 1 : 0;
    db.prepare(
      "INSERT INTO users (user_id, name, password_hash, password_enc, role, email, billing_only) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(
      input.user_id,
      input.name,
      input.password_hash,
      PASSWORD_VIEWABLE_ROLES.includes(input.role) ? (input.password_enc ?? null) : null,
      input.role,
      input.email ?? null,
      billingOnly,
    );
    return {
      user_id: input.user_id,
      name: input.name,
      role: input.role,
      active: 1,
      created_at: new Date().toISOString(),
      email: input.email ?? null,
      billing_only: billingOnly,
      google_linked: 0,
    };
  },

  // `email` is omittable (vs. explicit null) so a caller that doesn't know about email at all
  // can't accidentally wipe out a previously-set one on every plain name/role update.
  // Changing the email drops any Google link: the link was granted for the old address, so
  // whoever now holds that Google account must not keep access.
  // `billing_only` is omittable like `email`, and only an operator can keep it: changing the role
  // away from operator clears it, so a promoted user isn't left limited to Billing. Promotion to
  // Owner or Super Admin also clears `password_enc`: theirs can't be looked up.
  update(userId: string, input: { name: string; role: Role; email?: string | null; billing_only?: boolean }): PublicUser | undefined {
    const keep = input.billing_only === undefined ? null : input.billing_only ? 1 : 0;
    db.prepare(
      `UPDATE users SET billing_only = CASE WHEN ? <> 'operator' THEN 0 WHEN ? IS NULL THEN billing_only ELSE ? END, password_enc = CASE WHEN ? IN (${VIEWABLE_SQL}) THEN password_enc END WHERE user_id = ?`,
    ).run(input.role, keep, keep, input.role, userId);
    if (input.email !== undefined) {
      db.prepare(
        "UPDATE users SET name = ?, role = ?, google_sub = CASE WHEN email IS ? THEN google_sub END, email = ? WHERE user_id = ?",
      ).run(input.name, input.role, input.email, input.email, userId);
    } else {
      db.prepare("UPDATE users SET name = ?, role = ? WHERE user_id = ?").run(input.name, input.role, userId);
    }
    const updated = usersRepo.getById(userId);
    return updated && toPublic(updated);
  },

  setActive(userId: string, active: boolean): PublicUser | undefined {
    db.prepare("UPDATE users SET active = ? WHERE user_id = ?").run(active ? 1 : 0, userId);
    const updated = usersRepo.getById(userId);
    return updated && toPublic(updated);
  },

  /** `passwordEnc` is the encrypted copy the owner can look up. It's kept only for a viewable role, and
   *  leaving it out clears any old copy, so a stale password is never shown. */
  setPasswordHash(userId: string, passwordHash: string, passwordEnc: string | null = null): void {
    db.prepare(
      `UPDATE users SET password_hash = ?, password_enc = CASE WHEN role IN (${VIEWABLE_SQL}) THEN ? END WHERE user_id = ?`,
    ).run(passwordHash, passwordEnc, userId);
  },
};

import crypto from "node:crypto";
import { config } from "../config.js";

/**
 * Passwords the station hands out and the owner and Super Admin can look up again: customers'
 * portal passwords, and cashiers' and pump staff's sign-in passwords. Besides the hash that sign-in checks, the
 * password is kept encrypted with a key derived from JWT_SECRET, so the database and its backups
 * never hold it readable. If JWT_SECRET changes, old copies can no longer be shown (sign-in still
 * works from the hash) until the password is set again.
 *
 * `purpose` gives each kind of password its own key, so a copy from one table can't be read as
 * the other.
 */
export function passwordVault(purpose: string) {
  const key = crypto.createHash("sha256").update(`${purpose}:${config.jwtSecret}`).digest();
  return {
    encrypt(password: string): string {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
      return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(":");
    },

    /** Null when there is no stored copy, or it was made with a different JWT_SECRET. */
    decrypt(stored: string | null): string | null {
      if (!stored) return null;
      const [version, iv, tag, data] = stored.split(":");
      if (version !== "v1" || !iv || !tag || data === undefined) return null;
      try {
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
        decipher.setAuthTag(Buffer.from(tag, "base64"));
        return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
      } catch {
        return null;
      }
    },
  };
}

// Never change these names: copies already stored were encrypted under them.
export const customerPasswordVault = passwordVault("petropro-customer-password");
export const staffPasswordVault = passwordVault("petropro-staff-password");

/** Why a password someone typed can't be used, or null when it can. */
export function passwordProblem(password: string, minLength: number): string | null {
  if (password !== password.trim()) return "The password can't start or end with a space";
  if (password.length < minLength) return `Use at least ${minLength} characters`;
  if (password.length > 64) return "Use at most 64 characters";
  return null;
}

import crypto from "node:crypto";
import { config } from "../config.js";

/**
 * The station sets each customer's portal password itself, and the owner and Super Admin can look
 * it up later (Customers → Customer Login) to remind a customer. So besides the hash that sign-in
 * checks, the password is kept encrypted with a key derived from JWT_SECRET. The database and its
 * backups never hold it readable. If JWT_SECRET changes, old copies can no longer be shown (sign-in
 * still works from the hash) until the password is set again.
 */

const key = crypto.createHash("sha256").update(`petropro-customer-password:${config.jwtSecret}`).digest();

export function encryptCustomerPassword(password: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(":");
}

/** Null when there is no stored copy, or it was made with a different JWT_SECRET. */
export function decryptCustomerPassword(stored: string | null): string | null {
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
}

export const CUSTOMER_PASSWORD_MIN = 4;

/** Why a password the station typed can't be used, or null when it can. */
export function customerPasswordProblem(password: string): string | null {
  if (password !== password.trim()) return "The password can't start or end with a space";
  if (password.length < CUSTOMER_PASSWORD_MIN) return `Use at least ${CUSTOMER_PASSWORD_MIN} characters`;
  if (password.length > 64) return "Use at most 64 characters";
  return null;
}

/** Wrong passwords per customer, kept in memory: 5 in 15 minutes locks that login for a while. */
const failures = new Map<string, number[]>();
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 5;

export function customerLoginLocked(key: string, now = Date.now()): boolean {
  const recent = (failures.get(key) ?? []).filter((t) => t > now - WINDOW_MS);
  failures.set(key, recent);
  return recent.length >= MAX_FAILURES;
}

export function recordCustomerLoginFailure(key: string, now = Date.now()): void {
  failures.set(key, [...(failures.get(key) ?? []).filter((t) => t > now - WINDOW_MS), now]);
}

export function clearCustomerLoginFailures(key: string): void {
  failures.delete(key);
}

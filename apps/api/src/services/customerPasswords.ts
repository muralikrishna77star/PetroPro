import { customerPasswordVault, passwordProblem } from "./passwordVault.js";

/**
 * The station sets each customer's portal password itself, and the owner and Super Admin can look
 * it up later (Customers → Customer Login) to remind a customer. See services/passwordVault.ts for
 * how the readable copy is kept.
 */

export const encryptCustomerPassword = customerPasswordVault.encrypt;
export const decryptCustomerPassword = customerPasswordVault.decrypt;

export const CUSTOMER_PASSWORD_MIN = 4;

/** Why a password the station typed can't be used, or null when it can. */
export function customerPasswordProblem(password: string): string | null {
  return passwordProblem(password, CUSTOMER_PASSWORD_MIN);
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

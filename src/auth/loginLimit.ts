import { AppError } from "../lib/errors.js";

/**
 * Caps wrong owner passwords (D-22). Staff PINs already lock per device (pin.ts); the owner login is
 * the one form on the open internet with no device behind it, so failures are counted per email and
 * per client address. In memory is enough: the app runs as one process (D-22 says when to move it).
 */
export const WINDOW_MS = 15 * 60 * 1000;
export const MAX_PER_EMAIL = 10;
export const MAX_PER_IP = 20;
const MAX_KEYS = 50_000; // bounds memory if someone sprays many emails or addresses

type Entry = { fails: number; resetAt: number };
const counts = new Map<string, Entry>();

const keys = (email: string, ip: string) => [
  { key: `e:${email.trim().toLowerCase()}`, max: MAX_PER_EMAIL },
  { key: `i:${ip}`, max: MAX_PER_IP },
];

function live(key: string, now: number): Entry | undefined {
  const e = counts.get(key);
  if (e && e.resetAt <= now) {
    counts.delete(key);
    return undefined;
  }
  return e;
}

/** Throws 429 before the password is checked when either key has used up its attempts. */
export function assertLoginAllowed(email: string, ip: string, now = Date.now()): void {
  for (const { key, max } of keys(email, ip)) {
    const e = live(key, now);
    if (e && e.fails >= max) {
      const mins = Math.max(1, Math.ceil((e.resetAt - now) / 60_000));
      throw new AppError("TOO_MANY_ATTEMPTS", 429, `Too many sign-in attempts. Try again in ${mins} minute${mins === 1 ? "" : "s"}.`);
    }
  }
}

export function recordLoginFailure(email: string, ip: string, now = Date.now()): void {
  if (counts.size >= MAX_KEYS) {
    for (const [k, e] of counts) if (e.resetAt <= now) counts.delete(k);
    if (counts.size >= MAX_KEYS) counts.clear();
  }
  for (const { key } of keys(email, ip)) {
    const e = live(key, now);
    if (e) e.fails += 1;
    else counts.set(key, { fails: 1, resetAt: now + WINDOW_MS });
  }
}

/** A correct password clears the email's count; the address keeps its count so it cannot be reset by logging into its own shop. */
export function recordLoginSuccess(email: string): void {
  counts.delete(`e:${email.trim().toLowerCase()}`);
}

/** Tests only. */
export function resetLoginLimits(): void {
  counts.clear();
}

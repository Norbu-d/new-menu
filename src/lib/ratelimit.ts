import { AppError } from "./errors.js";

/**
 * Fixed-window counters in process memory (single VPS, single process; D-02).
 *
 * D-06: limit per table token + customer device cookie, NOT per IP. Bhutanese mobile traffic sits
 * behind carrier NAT (B-Mobile, TashiCell), so one IP is a whole café. IP gets only a very loose
 * backstop limit.
 */
type Window = { count: number; resetAt: number };

export class RateLimiter {
  private windows = new Map<string, Window>();
  private lastSweep = Date.now();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Returns true if allowed (and counts the hit). */
  hit(key: string, now = Date.now()): boolean {
    this.sweep(now);
    const w = this.windows.get(key);
    if (!w || w.resetAt <= now) {
      this.windows.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    w.count += 1;
    return w.count <= this.limit;
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [k, w] of this.windows) if (w.resetAt <= now) this.windows.delete(k);
  }

  reset(): void {
    this.windows.clear();
  }
}

const tooMany = () => new AppError("RATE_LIMITED", 429, "Too many requests. Please wait a moment and try again.");

// Orders: a real table orders a few rounds an hour.
const ordersPerDevicePerTable = new RateLimiter(8, 10 * 60_000);
const ordersPerTable = new RateLimiter(30, 10 * 60_000);
// Page views: generous, a menu gets refreshed a lot.
const viewsPerDevice = new RateLimiter(120, 60_000);
// IP is a weak signal only: high enough for a full café behind one carrier NAT address.
const perIp = new RateLimiter(1500, 60_000);

export function limitOrder(a: { tableId: string; deviceId: string; ip: string }): void {
  if (!perIp.hit(`ip:${a.ip}`)) throw tooMany();
  if (!ordersPerTable.hit(`t:${a.tableId}`)) throw tooMany();
  if (!ordersPerDevicePerTable.hit(`td:${a.tableId}:${a.deviceId}`)) throw tooMany();
}

export function limitView(a: { deviceId: string; ip: string }): void {
  if (!perIp.hit(`ip:${a.ip}`)) throw tooMany();
  if (!viewsPerDevice.hit(`d:${a.deviceId}`)) throw tooMany();
}

/** Tests only. */
export function resetRateLimits(): void {
  for (const l of [ordersPerDevicePerTable, ordersPerTable, viewsPerDevice, perIp]) l.reset();
}

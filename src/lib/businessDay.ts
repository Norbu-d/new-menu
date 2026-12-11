/**
 * Business-day boundaries in Asia/Thimphu. Bhutan is UTC+06:00 with no daylight saving, so a fixed
 * offset is exact. A shop's business day starts at `cutoffMinutes` after local midnight (default
 * 04:00), so a 01:30 order still belongs to the previous evening's takings.
 */
const THIMPHU_OFFSET_MS = 6 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

export function businessDayStart(now: Date, cutoffMinutes: number): Date {
  const local = now.getTime() + THIMPHU_OFFSET_MS - cutoffMinutes * 60_000;
  const localDayStart = Math.floor(local / DAY_MS) * DAY_MS;
  return new Date(localDayStart + cutoffMinutes * 60_000 - THIMPHU_OFFSET_MS);
}

/** "2026-12-11": the business date `now` falls in, as owners would write it. */
export function businessDate(now: Date, cutoffMinutes: number): string {
  const start = businessDayStart(now, cutoffMinutes);
  return new Date(start.getTime() + THIMPHU_OFFSET_MS).toISOString().slice(0, 10);
}

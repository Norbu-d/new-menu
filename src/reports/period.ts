import { z } from "zod";
import { Prisma } from "@prisma/client";
import { businessDate } from "../lib/businessDay.js";
import { badRequest } from "../lib/errors.js";

/**
 * Business-day ranges (Asia/Thimphu, UTC+6, no DST) with the shop's cutoff. A business date D runs
 * from D 00:00 local + cutoff to D+1 00:00 local + cutoff, so a 01:30 sale belongs to the evening before.
 */
const THIMPHU_OFFSET_MS = 6 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

export const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export function businessDateStart(date: string, cutoffMinutes: number): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) - THIMPHU_OFFSET_MS + cutoffMinutes * 60_000);
}

export function dayRange(date: string, cutoffMinutes: number): { start: Date; end: Date } {
  const start = businessDateStart(date, cutoffMinutes);
  return { start, end: new Date(start.getTime() + DAY_MS) };
}

/** Inclusive business-date range [from, to], at most 366 days. Defaults: last 30 business days. */
export function rangeQuery(q: unknown, cutoffMinutes: number) {
  const parsed = z.object({ from: DateStr.optional(), to: DateStr.optional() }).safeParse(q);
  if (!parsed.success) throw badRequest("from/to must be YYYY-MM-DD");
  const to = parsed.data.to ?? businessDate(new Date(), cutoffMinutes);
  const from = parsed.data.from ?? addDays(to, -29);
  if (from > to) throw badRequest("from must not be after to");
  const start = businessDateStart(from, cutoffMinutes);
  const end = new Date(businessDateStart(to, cutoffMinutes).getTime() + DAY_MS);
  if (end.getTime() - start.getTime() > 366 * DAY_MS) throw badRequest("Range is limited to one year");
  return { from, to, start, end };
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + n * DAY_MS).toISOString().slice(0, 10);
}

/** SQL fragment: the business date of a timestamptz column. */
export const businessDateSql = (column: Prisma.Sql, cutoffMinutes: number) =>
  Prisma.sql`((${column} AT TIME ZONE 'Asia/Thimphu') - make_interval(mins => ${cutoffMinutes}::int))::date`;

/** Postgres DATE -> "YYYY-MM-DD" (Prisma returns DATE as a UTC-midnight Date). */
export const dateOnly = (d: Date) => d.toISOString().slice(0, 10);

export const money = (v: Prisma.Decimal | number | string | null | undefined) => new Prisma.Decimal(v ?? 0).toFixed(2);

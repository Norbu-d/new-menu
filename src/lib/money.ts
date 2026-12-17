import { Prisma } from "@prisma/client";

/**
 * Money rules (progress.md + phase-5 gotchas):
 * - Decimal only, never JS numbers.
 * - GST is computed per LINE (price x qty), rounded half-up to 2 dp, then summed. Never on the total,
 *   or the printed bill disagrees with its own lines.
 */
export const D = (v: Prisma.Decimal.Value): Prisma.Decimal => new Prisma.Decimal(v);
export const ZERO = D(0);

const round2 = (v: Prisma.Decimal) => v.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

/** GST on one line. `ratePct` is a percent (5.00 = 5%). */
export function lineGst(unitPrice: Prisma.Decimal, qty: number, ratePct: Prisma.Decimal, pricesIncludeGst: boolean): Prisma.Decimal {
  if (ratePct.isZero()) return ZERO;
  const line = unitPrice.mul(qty);
  return round2(pricesIncludeGst ? line.mul(ratePct).div(D(100).add(ratePct)) : line.mul(ratePct).div(100));
}

/** The GST rate a new order line gets, frozen into gst_rate_snapshot. */
export function effectiveGstRate(shop: { gst_registered: boolean; gst_rate: Prisma.Decimal }, item: { is_exempt: boolean }): Prisma.Decimal {
  return shop.gst_registered && !item.is_exempt ? shop.gst_rate : ZERO;
}

export type LineLike = { price_snapshot: Prisma.Decimal; qty: number; gst_amount: Prisma.Decimal };

/**
 * Totals for a set of order lines.
 * subtotal = sum(price x qty) as listed on the menu; total = what the customer pays before service
 * charge / rounding (those are applied at billing, Phase 5).
 */
export function totals(lines: LineLike[], pricesIncludeGst: boolean): { subtotal: Prisma.Decimal; gst: Prisma.Decimal; total: Prisma.Decimal } {
  let subtotal = ZERO;
  let gst = ZERO;
  for (const l of lines) {
    subtotal = subtotal.add(l.price_snapshot.mul(l.qty));
    gst = gst.add(l.gst_amount);
  }
  return { subtotal, gst, total: pricesIncludeGst ? subtotal : subtotal.add(gst) };
}

/** "Nu 180" / "Nu 182.50". */
export function formatNu(v: Prisma.Decimal): string {
  const r = round2(v);
  return `Nu ${r.mod(1).isZero() ? r.toFixed(0) : r.toFixed(2)}`;
}

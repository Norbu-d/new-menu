import { Prisma } from "@prisma/client";
import { D, ZERO } from "../lib/money.js";

/**
 * Bill arithmetic, pure (no DB). Rules:
 * - Only SERVED order lines are billed. Cancelled are not; pending/preparing block the close.
 * - GST was already computed per line at order time (order_items.gst_amount): we only sum it.
 * - Stored `subtotal` is ALWAYS the net (ex-GST) value, so for every bill:
 *       subtotal + service_charge + gst_total + rounding = total
 *   whether menu prices include GST or not.
 * - Service charge = rate% of the net subtotal. For a GST-registered shop the service charge is
 *   taxable at the shop rate (assumption recorded in D-18: confirm with the shop's accountant).
 * - Total is rounded half-up to the whole Ngultrum; the difference is the `rounding` line.
 */
export type SourceLine = {
  name_snapshot: string;
  price_snapshot: Prisma.Decimal;
  gst_rate_snapshot: Prisma.Decimal;
  gst_amount: Prisma.Decimal;
  qty: number;
};

export type BillLine = {
  name: string;
  qty: number;
  unit_price: Prisma.Decimal;
  amount: Prisma.Decimal; // as listed on the menu (incl. GST if the shop lists prices incl. GST)
  gst: Prisma.Decimal;
  gst_rate: Prisma.Decimal;
  exempt: boolean; // zero-rated line on a GST-registered shop
};

export type BillTotals = {
  lines: BillLine[];
  taxable_net: Prisma.Decimal;
  exempt_net: Prisma.Decimal;
  subtotal: Prisma.Decimal; // net, ex-GST
  service_charge: Prisma.Decimal;
  service_charge_gst: Prisma.Decimal;
  gst_total: Prisma.Decimal;
  rounding: Prisma.Decimal;
  total: Prisma.Decimal;
};

const r2 = (v: Prisma.Decimal) => v.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

export function computeBill(
  source: SourceLine[],
  shop: { gst_registered: boolean; prices_include_gst: boolean; gst_rate: Prisma.Decimal; service_charge_rate: Prisma.Decimal },
): BillTotals {
  // Merge identical lines across rounds ("Veg Momo x 3"), keeping per-line GST sums.
  const merged = new Map<string, BillLine>();
  for (const l of source) {
    const key = `${l.name_snapshot}\u0000${l.price_snapshot.toFixed(2)}\u0000${l.gst_rate_snapshot.toFixed(2)}`;
    const amount = l.price_snapshot.mul(l.qty);
    const prev = merged.get(key);
    if (prev) {
      prev.qty += l.qty;
      prev.amount = prev.amount.add(amount);
      prev.gst = prev.gst.add(l.gst_amount);
    } else {
      merged.set(key, {
        name: l.name_snapshot,
        qty: l.qty,
        unit_price: l.price_snapshot,
        amount,
        gst: l.gst_amount,
        gst_rate: l.gst_rate_snapshot,
        exempt: shop.gst_registered && l.gst_rate_snapshot.isZero(),
      });
    }
  }
  const lines = [...merged.values()];

  let taxable_net = ZERO;
  let exempt_net = ZERO;
  let line_gst = ZERO;
  for (const l of lines) {
    const net = shop.prices_include_gst ? l.amount.sub(l.gst) : l.amount;
    if (l.gst_rate.isZero()) exempt_net = exempt_net.add(net);
    else taxable_net = taxable_net.add(net);
    line_gst = line_gst.add(l.gst);
  }
  const subtotal = taxable_net.add(exempt_net);
  const service_charge = r2(subtotal.mul(shop.service_charge_rate).div(100));
  const service_charge_gst =
    shop.gst_registered && !service_charge.isZero() ? r2(service_charge.mul(shop.gst_rate).div(100)) : ZERO;
  const gst_total = line_gst.add(service_charge_gst);
  const raw = subtotal.add(service_charge).add(gst_total);
  const total = raw.toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
  return { lines, taxable_net, exempt_net, subtotal, service_charge, service_charge_gst, gst_total, rounding: total.sub(raw), total: D(total) };
}

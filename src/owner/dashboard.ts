import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { authOf, requireOwner } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { ALL_REMOVED } from "../staff/lines.js";
import { businessDateSql, dateOnly, money, rangeQuery } from "../reports/period.js";

type DayRow = { d: Date; orders: number; served_value: Prisma.Decimal; gst: Prisma.Decimal };

/**
 * Owner dashboard. Revenue = SERVED orders (what the kitchen sent out), valued at the frozen
 * order_items.line_total. GST is reported separately from BILLED documents (paid sessions minus credit
 * notes): revenue and GST due are different numbers and both are shown (phase-5 gotcha).
 * Owner-only: requireOwner returns 403 to workers; nothing here is reachable from /staff/*.
 */
export async function dashboardRoutes(app: FastifyInstance): Promise<void> {
  app.get("/owner/dashboard", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    return withTenant(shop_id, async (tx) => {
      const shop = await tx.shop.findUniqueOrThrow({ where: { id: shop_id } });
      const r = rangeQuery(req.query, shop.business_day_cutoff);
      const bd = businessDateSql(Prisma.sql`o.created_at`, shop.business_day_cutoff);

      const days = await tx.$queryRaw<DayRow[]>`
        SELECT ${bd} AS d, count(DISTINCT o.id)::int AS orders,
               coalesce(sum(oi.line_total), 0) AS served_value, coalesce(sum(oi.gst_amount), 0) AS gst
        FROM orders o JOIN order_items oi ON oi.order_id = o.id AND oi.shop_id = o.shop_id
        WHERE o.shop_id = ${shop_id}::uuid AND o.status = 'served'
          AND o.created_at >= ${r.start} AND o.created_at < ${r.end}
        GROUP BY 1 ORDER BY 1`;

      const months = new Map<string, { orders: number; served_value: Prisma.Decimal }>();
      for (const d of days) {
        const k = dateOnly(d.d).slice(0, 7);
        const m = months.get(k) ?? { orders: 0, served_value: new Prisma.Decimal(0) };
        m.orders += d.orders;
        m.served_value = m.served_value.add(d.served_value);
        months.set(k, m);
      }

      const top = await tx.$queryRaw<{ name: string; qty: number; value: Prisma.Decimal }[]>`
        SELECT oi.name_snapshot AS name, sum(oi.qty)::int AS qty, sum(oi.line_total) AS value
        FROM orders o JOIN order_items oi ON oi.order_id = o.id AND oi.shop_id = o.shop_id
        WHERE o.shop_id = ${shop_id}::uuid AND o.status = 'served' AND oi.qty > 0
          AND o.created_at >= ${r.start} AND o.created_at < ${r.end}
        GROUP BY 1 ORDER BY value DESC, qty DESC LIMIT 10`;

      // Whole-order cancels plus items taken off orders, by the stage they happened at. An order
      // emptied by removing its last items is counted through those removals, not twice.
      const [cancel] = await tx.$queryRaw<{ pre: number; post: number }[]>`
        SELECT coalesce(sum(pre), 0)::int AS pre, coalesce(sum(post), 0)::int AS post FROM (
          SELECT count(*) FILTER (WHERE from_status = 'pending') AS pre,
                 count(*) FILTER (WHERE from_status IN ('preparing', 'served')) AS post
          FROM order_events
          WHERE shop_id = ${shop_id}::uuid AND to_status = 'cancelled'
            AND created_at >= ${r.start} AND created_at < ${r.end}
            AND (reason IS NULL OR reason NOT LIKE ${`${ALL_REMOVED}%`})
          UNION ALL
          SELECT count(*) FILTER (WHERE order_status = 'pending'),
                 count(*) FILTER (WHERE order_status IN ('preparing', 'served'))
          FROM order_item_removals
          WHERE shop_id = ${shop_id}::uuid AND created_at >= ${r.start} AND created_at < ${r.end}
        ) x`;

      const [counter] = await tx.$queryRaw<{ sales: number; value: Prisma.Decimal }[]>`
        SELECT count(DISTINCT o.id)::int AS sales, coalesce(sum(oi.line_total), 0) AS value
        FROM orders o JOIN order_items oi ON oi.order_id = o.id AND oi.shop_id = o.shop_id
        JOIN tables t ON t.id = o.table_id AND t.shop_id = o.shop_id
        WHERE o.shop_id = ${shop_id}::uuid AND o.status = 'served' AND t.is_counter AND NOT t.is_pickup
          AND o.created_at >= ${r.start} AND o.created_at < ${r.end}`;

      const billed = await tx.tableSession.aggregate({
        where: { status: "paid", paid_at: { gte: r.start, lt: r.end } },
        _sum: { total: true, gst_total: true },
        _count: true,
      });
      const credited = await tx.creditNote.aggregate({
        where: { issued_at: { gte: r.start, lt: r.end } },
        _sum: { total: true, gst_total: true },
        _count: true,
      });
      const billedGst = billed._sum.gst_total ?? new Prisma.Decimal(0);
      const creditedGst = credited._sum.gst_total ?? new Prisma.Decimal(0);
      const servedTotal = days.reduce((a, d) => a.add(d.served_value), new Prisma.Decimal(0));

      return {
        range: { from: r.from, to: r.to },
        served: { orders: days.reduce((a, d) => a + d.orders, 0), value: money(servedTotal) },
        counter_sales: { sales: counter?.sales ?? 0, value: money(counter?.value) }, // part of served, not extra
        revenue_by_day: days.map((d) => ({ date: dateOnly(d.d), orders: d.orders, served_value: money(d.served_value) })),
        revenue_by_month: [...months.entries()].map(([month, m]) => ({ month, orders: m.orders, served_value: money(m.served_value) })),
        top_items: top.map((t) => ({ name: t.name, qty: t.qty, value: money(t.value) })),
        cancellations: { before_accept: cancel?.pre ?? 0, after_accept: cancel?.post ?? 0 },
        billing: {
          bills: billed._count,
          billed_total: money(billed._sum.total),
          credit_notes: credited._count,
          credited_total: money(credited._sum.total),
          gst_billed: money(billedGst),
          gst_credited: money(creditedGst),
          gst_due: money(billedGst.sub(creditedGst)),
        },
      };
    });
  });
}

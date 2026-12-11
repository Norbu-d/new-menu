import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { authOf, requireOwner } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { money, rangeQuery } from "./period.js";

/**
 * Anti-skimming metrics from the append-only order_events trail.
 * The signal is cancelling AFTER the kitchen accepted (from_status preparing/served); a cancel before
 * accept is noise (customer changed their mind) and is always reported apart.
 */
const NEAR_CLOSE_MS = 60 * 60 * 1000;

export async function fraudRoutes(app: FastifyInstance): Promise<void> {
  app.get("/owner/fraud", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    return withTenant(shop_id, async (tx) => {
      const shop = await tx.shop.findUniqueOrThrow({ where: { id: shop_id } });
      const r = rangeQuery(req.query, shop.business_day_cutoff);

      const perStaff = await tx.$queryRaw<
        { user_id: string; name: string | null; device_id: string | null; device: string | null; accepted: number; served: number; cancel_pre: number; cancel_post: number }[]
      >`
        SELECT e.actor_user_id AS user_id, u.name, e.device_id, d.label AS device,
          count(*) FILTER (WHERE e.to_status = 'preparing')::int AS accepted,
          count(*) FILTER (WHERE e.to_status = 'served')::int AS served,
          count(*) FILTER (WHERE e.to_status = 'cancelled' AND e.from_status = 'pending')::int AS cancel_pre,
          count(*) FILTER (WHERE e.to_status = 'cancelled' AND e.from_status IN ('preparing', 'served'))::int AS cancel_post
        FROM order_events e
        LEFT JOIN users u ON u.id = e.actor_user_id AND u.shop_id = e.shop_id
        LEFT JOIN devices d ON d.id = e.device_id AND d.shop_id = e.shop_id
        WHERE e.shop_id = ${shop_id}::uuid AND e.actor_user_id IS NOT NULL
          AND e.created_at >= ${r.start} AND e.created_at < ${r.end}
        GROUP BY 1, 2, 3, 4
        ORDER BY cancel_post DESC, accepted DESC`;

      const postPrep = await tx.$queryRaw<
        { at: Date; short_code: string; table: string; value: Prisma.Decimal; reason: string | null; from_status: string; staff: string | null; device: string | null }[]
      >`
        SELECT e.created_at AS at, o.short_code, t.label AS table, coalesce(sum(oi.line_total), 0) AS value,
               e.reason, e.from_status::text AS from_status, u.name AS staff, d.label AS device
        FROM order_events e
        JOIN orders o ON o.id = e.order_id AND o.shop_id = e.shop_id
        JOIN tables t ON t.id = o.table_id AND t.shop_id = o.shop_id
        LEFT JOIN order_items oi ON oi.order_id = o.id AND oi.shop_id = o.shop_id
        LEFT JOIN users u ON u.id = e.actor_user_id AND u.shop_id = e.shop_id
        LEFT JOIN devices d ON d.id = e.device_id AND d.shop_id = e.shop_id
        WHERE e.shop_id = ${shop_id}::uuid AND e.to_status = 'cancelled' AND e.from_status IN ('preparing', 'served')
          AND e.created_at >= ${r.start} AND e.created_at < ${r.end}
        GROUP BY e.id, o.short_code, t.label, u.name, d.label
        ORDER BY e.created_at DESC LIMIT 200`;

      const hours = await tx.$queryRaw<{ h: number; pre: number; post: number }[]>`
        SELECT extract(hour FROM e.created_at AT TIME ZONE 'Asia/Thimphu')::int AS h,
               count(*) FILTER (WHERE e.from_status = 'pending')::int AS pre,
               count(*) FILTER (WHERE e.from_status IN ('preparing', 'served'))::int AS post
        FROM order_events e
        WHERE e.shop_id = ${shop_id}::uuid AND e.to_status = 'cancelled'
          AND e.created_at >= ${r.start} AND e.created_at < ${r.end}
        GROUP BY 1`;
      const byHour = Array.from({ length: 24 }, (_, h) => ({ hour: h, before_accept: 0, after_accept: 0 }));
      for (const x of hours) Object.assign(byHour[x.h]!, { before_accept: x.pre, after_accept: x.post });

      // "Near shift end": post-accept cancels and voids in the hour before the day's last payment.
      const lastPaid = await tx.$queryRaw<{ last: Date }[]>`
        SELECT max(paid_at) AS last FROM table_sessions
        WHERE shop_id = ${shop_id}::uuid AND status = 'paid' AND paid_at >= ${r.start} AND paid_at < ${r.end}
        GROUP BY ((paid_at AT TIME ZONE 'Asia/Thimphu') - make_interval(mins => ${shop.business_day_cutoff}::int))::date`;
      const voids = await tx.tableSession.findMany({
        where: { status: "void", closed_at: { gte: r.start, lt: r.end } },
        select: { closed_at: true },
      });
      const nearClose = (t: Date) => lastPaid.some((l) => t <= l.last && l.last.getTime() - t.getTime() <= NEAR_CLOSE_MS);

      const total = perStaff.reduce((a, s) => ({ accepted: a.accepted + s.accepted, post: a.post + s.cancel_post }), { accepted: 0, post: 0 });
      return {
        range: { from: r.from, to: r.to },
        after_accept_rate: total.accepted ? +(total.post / total.accepted).toFixed(4) : 0,
        per_staff: perStaff.map((s) => ({
          ...s,
          after_accept_rate: s.accepted ? +(s.cancel_post / s.accepted).toFixed(4) : 0,
        })),
        cancellations_after_accept: postPrep.map((c) => ({ ...c, at: c.at.toISOString(), value: money(c.value) })),
        by_hour: byHour,
        near_close: {
          window_minutes: NEAR_CLOSE_MS / 60000,
          cancellations_after_accept: postPrep.filter((c) => nearClose(c.at)).length,
          voids: voids.filter((v) => v.closed_at && nearClose(v.closed_at)).length,
          voids_total: voids.length,
        },
      };
    });
  });
}

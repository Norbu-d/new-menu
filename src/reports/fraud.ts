import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { authOf, requireOwner } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { ALL_REMOVED } from "../staff/lines.js";
import { money, rangeQuery } from "./period.js";

/**
 * Anti-skimming metrics from the append-only order_events trail.
 * The signal is cancelling AFTER the kitchen accepted (from_status preparing/served); a cancel before
 * accept is noise (customer changed their mind) and is always reported apart.
 */
const AUTO = `${ALL_REMOVED}%`;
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
          AND (e.reason IS NULL OR e.reason NOT LIKE ${AUTO})
        GROUP BY 1, 2, 3, 4
        ORDER BY cancel_post DESC, accepted DESC`;

      // Items taken off an order: counted with cancels, at the stage they were removed.
      const removedBy = await tx.$queryRaw<{ user_id: string | null; name: string | null; device_id: string | null; device: string | null; pre: number; post: number }[]>`
        SELECT r.actor_user_id AS user_id, u.name, r.device_id, d.label AS device,
          count(*) FILTER (WHERE r.order_status = 'pending')::int AS pre,
          count(*) FILTER (WHERE r.order_status IN ('preparing', 'served'))::int AS post
        FROM order_item_removals r
        LEFT JOIN users u ON u.id = r.actor_user_id AND u.shop_id = r.shop_id
        LEFT JOIN devices d ON d.id = r.device_id AND d.shop_id = r.shop_id
        WHERE r.shop_id = ${shop_id}::uuid AND r.created_at >= ${r.start} AND r.created_at < ${r.end}
        GROUP BY 1, 2, 3, 4`;
      const staffRows = perStaff.map((s) => ({ ...s, items_removed_pre: 0, items_removed_post: 0 }));
      for (const x of removedBy) {
        let row = staffRows.find((s) => s.user_id === x.user_id && s.device_id === x.device_id);
        if (!row) {
          row = { user_id: x.user_id ?? "", name: x.name, device_id: x.device_id, device: x.device, accepted: 0, served: 0, cancel_pre: 0, cancel_post: 0, items_removed_pre: 0, items_removed_post: 0 };
          staffRows.push(row);
        }
        row.items_removed_pre = x.pre;
        row.items_removed_post = x.post;
      }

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
        HAVING coalesce(sum(oi.qty), 0) > 0
        ORDER BY e.created_at DESC LIMIT 200`;
      const removedPost = await tx.$queryRaw<
        { at: Date; short_code: string; table: string; value: Prisma.Decimal; reason: string; from_status: string; staff: string | null; device: string | null; qty: number; item: string }[]
      >`
        SELECT r.created_at AS at, o.short_code, t.label AS table, r.value, r.reason, r.order_status::text AS from_status,
               u.name AS staff, d.label AS device, r.qty, oi.name_snapshot AS item
        FROM order_item_removals r
        JOIN orders o ON o.id = r.order_id AND o.shop_id = r.shop_id
        JOIN tables t ON t.id = o.table_id AND t.shop_id = o.shop_id
        JOIN order_items oi ON oi.id = r.order_item_id AND oi.shop_id = r.shop_id
        LEFT JOIN users u ON u.id = r.actor_user_id AND u.shop_id = r.shop_id
        LEFT JOIN devices d ON d.id = r.device_id AND d.shop_id = r.shop_id
        WHERE r.shop_id = ${shop_id}::uuid AND r.order_status IN ('preparing', 'served')
          AND r.created_at >= ${r.start} AND r.created_at < ${r.end}
        ORDER BY r.created_at DESC LIMIT 200`;
      const afterAccept = [
        ...postPrep.map((c) => ({ ...c, kind: "order" as const, item: null as string | null })),
        ...removedPost.map(({ qty, item, ...c }) => ({ ...c, kind: "items" as const, item: `${qty} × ${item}` })),
      ]
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .slice(0, 200);

      const hours = await tx.$queryRaw<{ h: number; pre: number; post: number }[]>`
        SELECT extract(hour FROM e.created_at AT TIME ZONE 'Asia/Thimphu')::int AS h,
               count(*) FILTER (WHERE e.from_status = 'pending')::int AS pre,
               count(*) FILTER (WHERE e.from_status IN ('preparing', 'served'))::int AS post
        FROM order_events e
        WHERE e.shop_id = ${shop_id}::uuid AND e.to_status = 'cancelled'
          AND e.created_at >= ${r.start} AND e.created_at < ${r.end}
          AND (e.reason IS NULL OR e.reason NOT LIKE ${AUTO})
        GROUP BY 1
        UNION ALL
        SELECT extract(hour FROM r.created_at AT TIME ZONE 'Asia/Thimphu')::int AS h,
               count(*) FILTER (WHERE r.order_status = 'pending')::int AS pre,
               count(*) FILTER (WHERE r.order_status IN ('preparing', 'served'))::int AS post
        FROM order_item_removals r
        WHERE r.shop_id = ${shop_id}::uuid AND r.created_at >= ${r.start} AND r.created_at < ${r.end}
        GROUP BY 1`;
      const byHour = Array.from({ length: 24 }, (_, h) => ({ hour: h, before_accept: 0, after_accept: 0 }));
      for (const x of hours) { const b = byHour[x.h]!; b.before_accept += x.pre; b.after_accept += x.post; }

      // "Near shift end": post-accept cancels and voids in the hour before the day's last payment.
      const lastPaid = await tx.$queryRaw<{ last: Date }[]>`
        SELECT max(paid_at) AS last FROM table_sessions
        WHERE shop_id = ${shop_id}::uuid AND status = 'paid' AND paid_at >= ${r.start} AND paid_at < ${r.end}
        GROUP BY ((paid_at AT TIME ZONE 'Asia/Thimphu') - make_interval(mins => ${shop.business_day_cutoff}::int))::date`;
      const voids = await tx.tableSession.findMany({
        where: { status: "void", is_pickup: false, orders: { some: {} }, closed_at: { gte: r.start, lt: r.end } },
        select: { closed_at: true },
      });
      // Phone orders nobody came for, or called off, before cooking started (D-38). Nothing was made, so they are
      // not in the rates above. Later cancellations of a phone order are ordinary ones and are listed there.
      const phone = await tx.phoneOrder.findMany({
        where: { status: "cancelled", closed_at: { gte: r.start, lt: r.end } },
        orderBy: { closed_at: "desc" },
        take: 200,
        select: { closed_at: true, due_at: true, name: true, items: true, cancel_reason: true },
      });
      const nearClose = (t: Date) => lastPaid.some((l) => t <= l.last && l.last.getTime() - t.getTime() <= NEAR_CLOSE_MS);

      const total = staffRows.reduce((a, s) => ({ accepted: a.accepted + s.accepted, post: a.post + s.cancel_post + s.items_removed_post }), { accepted: 0, post: 0 });
      return {
        range: { from: r.from, to: r.to },
        after_accept_rate: total.accepted ? +(total.post / total.accepted).toFixed(4) : 0,
        per_staff: staffRows.map((s) => ({
          ...s,
          after_accept_rate: s.accepted ? +((s.cancel_post + s.items_removed_post) / s.accepted).toFixed(4) : 0,
        })),
        cancellations_after_accept: afterAccept.map((c) => ({ ...c, at: c.at.toISOString(), value: money(c.value) })),
        phone_cancelled: phone.map((p) => ({
          at: p.closed_at!.toISOString(), due_at: p.due_at.toISOString(), name: p.name, reason: p.cancel_reason,
          what: (p.items as { name: string; qty: number }[]).map((i) => `${i.qty} ${i.name}`).join(", "),
        })),
        by_hour: byHour,
        near_close: {
          window_minutes: NEAR_CLOSE_MS / 60000,
          cancellations_after_accept: afterAccept.filter((c) => nearClose(c.at)).length,
          voids: voids.filter((v) => v.closed_at && nearClose(v.closed_at)).length,
          voids_total: voids.length,
        },
      };
    });
  });
}

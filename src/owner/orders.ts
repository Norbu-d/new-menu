import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { authOf, requireOwner } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { badRequest } from "../lib/errors.js";
import { money } from "../reports/period.js";
import { OrdersQuery } from "./schemas.js";

/**
 * Order history with CURSOR pagination (offset breaks on busy shops: rows shift under the reader).
 * Cursor = base64url("<created_at ISO>|<id>"); index (shop_id, created_at, id) serves the scan.
 */
const encode = (at: Date, id: string) => Buffer.from(`${at.toISOString()}|${id}`).toString("base64url");
function decode(c: string): { at: Date; id: string } {
  const [iso, id] = Buffer.from(c, "base64url").toString("utf8").split("|");
  const at = new Date(iso ?? "");
  if (!id || Number.isNaN(at.getTime()) || !/^[0-9a-f-]{36}$/.test(id)) throw badRequest("Invalid cursor");
  return { at, id };
}

export async function ownerOrderRoutes(app: FastifyInstance): Promise<void> {
  app.get("/owner/orders", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    const q = OrdersQuery.parse(req.query);
    const where: Prisma.OrderWhereInput = {};
    if (q.status) where.status = q.status;
    if (q.cursor) {
      const c = decode(q.cursor);
      where.OR = [{ created_at: { lt: c.at } }, { created_at: c.at, id: { lt: c.id } }];
    }
    const rows = await withTenant(shop_id, (tx) =>
      tx.order.findMany({
        where,
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        take: q.limit + 1,
        include: {
          table: { select: { label: true } },
          items: { select: { id: true, name_snapshot: true, qty: true, removed_qty: true, line_total: true, note: true } },
          session: { select: { id: true, status: true, credit_note: { select: { id: true } } } },
          removals: { orderBy: { created_at: "asc" }, select: { qty: true, reason: true, created_at: true, order_status: true, line: { select: { name_snapshot: true } } } },
          events: { orderBy: { created_at: "asc" }, select: { from_status: true, to_status: true, reason: true, created_at: true } },
        },
      }),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      orders: page.map((o) => ({
        id: o.id,
        short_code: o.short_code,
        table: o.table.label,
        status: o.status,
        created_at: o.created_at.toISOString(),
        value: money(o.items.reduce((a, i) => a.add(i.line_total), new Prisma.Decimal(0))),
        items: o.items.map((i) => ({ id: i.id, name: i.name_snapshot, qty: i.qty, removed_qty: i.removed_qty, note: i.note })),
        // What the owner may still do: change an open bill, or credit (refund) a paid one.
        session: { id: o.session.id, status: o.session.status, credited: !!o.session.credit_note },
        removals: o.removals.map((r) => ({ item: r.line.name_snapshot, qty: r.qty, reason: r.reason, stage: r.order_status, created_at: r.created_at.toISOString() })),
        events: o.events.map((e) => ({ ...e, created_at: e.created_at.toISOString() })),
      })),
      next_cursor: rows.length > q.limit && last ? encode(last.created_at, last.id) : null,
    };
  });
}

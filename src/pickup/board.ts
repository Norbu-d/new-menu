import type { Tx } from "../db/tenant.js";
import { computeBill } from "../billing/compute.js";
import { DRINK_SECTION } from "../staff/snapshot.js";
import { pickupSettings } from "./orders.js";

const RECENT_MS = 3 * 3600 * 1000;

/** The pickup part of the staff board. Null = nothing here is on or still open, and the board is as it always was. */
export async function pickupBoard(tx: Tx, shopId: string, phone: boolean) {
  const settings = await pickupSettings(tx, shopId);
  if (!settings) return null;
  const shop = await tx.shop.findUniqueOrThrow({ where: { id: shopId } });
  const rows = await tx.pickupOrder.findMany({
    where: { order: { OR: [{ status: { in: ["pending", "preparing"] } }, { completed_at: { gte: new Date(Date.now() - RECENT_MS) } }] } },
    orderBy: { order: { created_at: "asc" } },
    take: 200,
    include: {
      order: {
        include: {
          call: true,
          phone: { select: { kind: true, phone: true, note: true, due_at: true } },
          session: { select: { status: true, total: true, credit_note: { select: { id: true } } } },
          items: { include: { item: { select: { category: true } } }, orderBy: { name_snapshot: "asc" } },
        },
      },
    },
  });
  const tableCalls = await tx.orderCall.findMany({ where: { order: { status: "preparing", session: { is_pickup: false } } } });
  const open = tableCalls.length > 0 || rows.some((r) => r.order.status === "pending" || r.order.status === "preparing");
  if (!settings.enabled && !settings.ring_tables && !open && !phone) return null;
  return {
    pay_first: settings.pay_first,
    ring_tables: settings.ring_tables,
    table_calls: Object.fromEntries(tableCalls.map((c) => [c.order_id, c.ready_at.toISOString()])),
    orders: rows.map(({ order: o, ...p }) => {
      const paid = o.session.status === "paid";
      return {
        id: o.id,
        session_id: o.session_id,
        short_code: o.short_code,
        name: p.name,
        status: o.status,
        /** The kitchen must wait: this order is paid before it is made. */
        pay_first: p.pay_first,
        paid,
        refunded: !!o.session.credit_note,
        total: (paid ? o.session.total : computeBill(o.items, shop).total).toFixed(2),
        created_at: o.created_at.toISOString(),
        completed_at: o.completed_at?.toISOString() ?? null,
        /** Taken on the phone (D-38). */
        ...(o.phone ? { phone: { ...o.phone, due_at: o.phone.due_at.toISOString() } } : {}),
        ready_at: o.call?.ready_at.toISOString() ?? null,
        items: o.items.map((i) => ({ id: i.id, name_snapshot: i.name_snapshot, qty: i.qty, removed_qty: i.removed_qty, note: i.note, drink: DRINK_SECTION.test(i.item.category) })),
      };
    }),
  };
}

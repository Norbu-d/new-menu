import type { Tx } from "../db/tenant.js";
import { pickupSettings } from "../pickup/orders.js";
import { DRINK_SECTION } from "../staff/snapshot.js";

export type PhoneItem = { item_id: string; name: string; qty: number; note: string | null };

/** Waiting phone orders for the staff board, soonest first. Null = the feature is off and nothing of it is left open. */
export async function phoneBoard(tx: Tx, shopId: string) {
  const settings = await pickupSettings(tx, shopId);
  if (!settings) return null;
  const rows = await tx.phoneOrder.findMany({ where: { status: "waiting" }, orderBy: [{ ring_at: "asc" }, { id: "asc" }], take: 300 });
  const unseated = settings.phone_orders || rows.length ? 1 : await tx.pickupOrder.count({ where: { order: { status: "preparing", phone: { kind: "eat_in" } } } });
  if (!unseated) return null;
  const tables = await tx.table.findMany({ where: { active: true, is_counter: false }, select: { id: true, label: true } });
  const ids = [...new Set(rows.flatMap((r) => (r.items as PhoneItem[]).map((i) => i.item_id)))];
  const category = new Map((ids.length ? await tx.menuItem.findMany({ where: { id: { in: ids } }, select: { id: true, category: true } }) : []).map((m) => [m.id, m.category]));
  return {
    enabled: settings.phone_orders,
    tables,
    /** Shaped like a pickup ticket that came in at `ring_at`, so the board can show and ring it as one. */
    orders: rows.map((r) => ({
      id: r.id,
      pickup: true as const,
      phone_wait: true as const,
      status: "pending" as const,
      created_at: r.ring_at.toISOString(),
      completed_at: null,
      short_code: "",
      name: r.name,
      phone: { kind: r.kind, phone: r.phone, note: r.note, due_at: r.due_at.toISOString() },
      items: (r.items as PhoneItem[]).map((i) => ({ id: i.item_id, name_snapshot: i.name, qty: i.qty, removed_qty: 0, note: i.note, drink: DRINK_SECTION.test(category.get(i.item_id) ?? "") })),
    })),
  };
}

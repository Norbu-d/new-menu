import { withTenant } from "../db/tenant.js";
import { computeBill } from "../billing/compute.js";
import { paidSum, paymentView } from "../billing/payments.js";
import { isDrinkSection } from "../menu/drinks.js";
import { isHeld } from "../orders/drinksFirst.js";
import { phoneBoard } from "../phone/board.js";
import { pickupBoard } from "../pickup/board.js";
import { shopVersion } from "../events/bus.js";

const RECENT_MS = 3 * 3600 * 1000;

/**
 * Everything the board needs, in one payload. Sent in full on SSE connect, reconnect and after every
 * change (D-05: snapshots, not deltas), and by the 10 s polling fallback.
 */
export async function buildSnapshot(shopId: string) {
  const asOf = new Date().toISOString(); // before the reads: the board uses it to tell which changes this cannot hold yet
  return withTenant(shopId, async (tx) => {
    const since = new Date(Date.now() - RECENT_MS);
    const orders = await tx.order.findMany({
      where: {
        table: { is_counter: false }, // counter sales were handed over already: nothing for the kitchen
        OR: [{ status: { in: ["pending", "preparing"] } }, { status: { in: ["served", "cancelled"] }, completed_at: { gte: since } }],
      },
      orderBy: { created_at: "asc" },
      take: 200,
      include: {
        table: { select: { label: true } },
        phone: { select: { name: true, note: true } },
        food_order: { select: { short_code: true, status: true, food_held_at: true, food_asked_at: true } },
        drinks_order: { select: { status: true, completed_at: true } },
        items: {
          select: { id: true, name_snapshot: true, qty: true, removed_qty: true, note: true, item: { select: { category: true } } },
          orderBy: { name_snapshot: "asc" },
        },
      },
    });
    // Open bills for the counter's Bills tab: running total + how many orders are still cooking.
    const shop = await tx.shop.findUniqueOrThrow({ where: { id: shopId }, select: { status: true, closed_at: true, drinks_first: true, gst_registered: true, prices_include_gst: true, gst_rate: true, service_charge_rate: true } });
    const open = await tx.tableSession.findMany({
      where: { status: "open", is_pickup: false },
      orderBy: { opened_at: "asc" },
      include: {
        table: { select: { label: true } },
        part_payments: { where: { removed_at: null }, orderBy: [{ created_at: "asc" }, { id: "asc" }] },
        orders: { orderBy: { created_at: "asc" }, select: { id: true, short_code: true, status: true, food_held_at: true, food_asked_at: true, items: { select: { name_snapshot: true, price_snapshot: true, gst_rate_snapshot: true, qty: true, gst_amount: true } } } },
      },
    });
    const sessions = open.map((s) => {
      const live = s.orders.filter((o) => o.status !== "cancelled");
      // The same arithmetic as the receipt, service charge and rounding included: staff collect this figure.
      const bill = computeBill(live.flatMap((o) => o.items), shop);
      return {
        id: s.id,
        table: s.table.label,
        table_id: s.table_id,
        /** The next guests have, or will get, their own bill (D-37). */
        set_aside: !!s.set_aside_at,
        order_list: live.map((o) => ({
          id: o.id, short_code: o.short_code, status: o.status,
          text: o.items.filter((i) => i.qty > 0).map((i) => `${i.qty} ${i.name_snapshot}`).join(", "),
        })),
        opened_at: s.opened_at.toISOString(),
        orders: live.length,
        in_kitchen: live.filter((o) => o.status === "pending" || o.status === "preparing").length,
        /** How many of those are food the guests have not asked for yet (D-41). */
        food_later: live.filter(isHeld).length,
        total_so_far: bill.total.toFixed(2),
        /** Paid in parts (D-39): what is still to pay, below zero if a dish came off after the guests paid. */
        due: bill.total.sub(paidSum(s.part_payments)).toFixed(2),
        payments: s.part_payments.map(paymentView),
        service_charge: bill.service_charge.toFixed(2),
      };
    });
    const menu = await tx.menuItem.findMany({
      where: { deleted_at: null },
      orderBy: [{ sort_order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, category: true, available: true, price: true, stock_count: true },
    });
    const phone = await phoneBoard(tx, shopId); // null unless the shop takes phone orders (D-38)
    const pickup = await pickupBoard(tx, shopId, !!phone); // null unless the shop has pickup orders (D-33)
    return {
      server_time: asOf,
      paused: shop.status === "suspended",
      drinks_first: shop.drinks_first,
      closed_at: shop.closed_at?.toISOString() ?? null, // guests' QR codes are off since then (D-43)
      orders: orders.map((o) => ({
        id: o.id,
        short_code: o.short_code,
        session_id: o.session_id,
        table: o.table.label,
        status: o.status,
        // For the kitchen, food that waited is new from the moment it was asked for.
        created_at: (o.food_asked_at ?? o.created_at).toISOString(),
        accepted_at: o.accepted_at?.toISOString() ?? null,
        completed_at: o.completed_at?.toISOString() ?? null,
        ...(o.phone ? { phone: o.phone } : {}),
        ...(isHeld(o) ? { held: true, drinks_out_at: o.drinks_order?.status === "served" ? (o.drinks_order.completed_at?.toISOString() ?? null) : null } : {}),
        ...(o.food_order && isHeld(o.food_order) ? { food_waits: o.food_order.short_code } : {}),
        items: o.items.map(({ item, ...i }) => ({ ...i, drink: isDrinkSection(item.category) })),
      })),
      sessions,
      menu: menu.map((m) => ({ ...m, price: m.price.toFixed(2), drink: isDrinkSection(m.category) })),
      ...(pickup ? { pickup } : {}),
      ...(phone ? { phone } : {}),
    };
  });
}
export type Snapshot = Awaited<ReturnType<typeof buildSnapshot>>;

const building = new Map<string, { version: number; snap: Promise<Snapshot> }>();

/**
 * One read for all of a shop's screens: after a change every open tablet wants the same snapshot at the
 * same moment. A read already under way is shared only if nothing has changed since it began.
 */
export function sharedSnapshot(shopId: string): Promise<Snapshot> {
  const version = shopVersion(shopId);
  const now = building.get(shopId);
  if (now?.version === version) return now.snap;
  const entry = { version, snap: buildSnapshot(shopId) };
  building.set(shopId, entry);
  const done = () => { if (building.get(shopId) === entry) building.delete(shopId); };
  entry.snap.then(done, done);
  return entry.snap;
}

import { withTenant } from "../db/tenant.js";
import { totals } from "../lib/money.js";

const RECENT_MS = 3 * 3600 * 1000;

/** Menu sections the counter pours rather than the kitchen cooks: listed apart on kitchen tickets. */
const DRINK_SECTION = /\b(drinks?|beverages?|juices?|teas?|coffees?|bar|shakes?|lassis?|sodas?|soft drinks)\b/i;

/**
 * Everything the board needs, in one payload. Sent in full on SSE connect, reconnect and after every
 * change (D-05: snapshots, not deltas), and by the 10 s polling fallback.
 */
export async function buildSnapshot(shopId: string) {
  return withTenant(shopId, async (tx) => {
    const since = new Date(Date.now() - RECENT_MS);
    const orders = await tx.order.findMany({
      where: {
        OR: [{ status: { in: ["pending", "preparing"] } }, { status: { in: ["served", "cancelled"] }, completed_at: { gte: since } }],
      },
      orderBy: { created_at: "asc" },
      take: 200,
      include: {
        table: { select: { label: true } },
        items: {
          select: { id: true, name_snapshot: true, qty: true, removed_qty: true, note: true, item: { select: { category: true } } },
          orderBy: { name_snapshot: "asc" },
        },
      },
    });
    // Open bills for the counter's Bills tab: running total + how many orders are still cooking.
    const shop = await tx.shop.findUniqueOrThrow({ where: { id: shopId }, select: { prices_include_gst: true } });
    const open = await tx.tableSession.findMany({
      where: { status: "open" },
      orderBy: { opened_at: "asc" },
      include: {
        table: { select: { label: true } },
        orders: { select: { status: true, items: { select: { price_snapshot: true, qty: true, gst_amount: true } } } },
      },
    });
    const sessions = open.map((s) => {
      const live = s.orders.filter((o) => o.status !== "cancelled");
      return {
        id: s.id,
        table: s.table.label,
        opened_at: s.opened_at.toISOString(),
        orders: live.length,
        in_kitchen: live.filter((o) => o.status === "pending" || o.status === "preparing").length,
        total_so_far: totals(live.flatMap((o) => o.items), shop.prices_include_gst).total.toFixed(2),
      };
    });
    const menu = await tx.menuItem.findMany({
      where: { deleted_at: null },
      orderBy: [{ sort_order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, category: true, available: true },
    });
    return {
      server_time: new Date().toISOString(),
      orders: orders.map((o) => ({
        id: o.id,
        short_code: o.short_code,
        table: o.table.label,
        status: o.status,
        created_at: o.created_at.toISOString(),
        accepted_at: o.accepted_at?.toISOString() ?? null,
        completed_at: o.completed_at?.toISOString() ?? null,
        items: o.items.map(({ item, ...i }) => ({ ...i, drink: DRINK_SECTION.test(item.category) })),
      })),
      sessions,
      menu,
    };
  });
}
export type Snapshot = Awaited<ReturnType<typeof buildSnapshot>>;

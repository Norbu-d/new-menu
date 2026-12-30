import type { Tx } from "../db/tenant.js";
import { AppError } from "../lib/errors.js";

/**
 * Which bill an order at a table goes on (D-37). A table has one CURRENT open bill and may have earlier
 * ones that are set aside: still open, waiting to be paid. A phone that already ordered on the current
 * bill just adds to it. Any other phone is asked, because the app cannot see who sits at the table.
 */
export type Party = "join" | "own" | "new";

/** The order is not placed yet: the guest's page asks and sends the same order again with the answer. */
export class WhoseBill extends AppError {
  constructor(public readonly options: Party[]) {
    // Shown as it is only by a menu page opened before this question existed.
    super("WHOSE_BILL", 409, "This table has an unpaid bill. Please reload the menu and send again: your dishes are kept.");
  }
}

type OpenBill = { id: string; set_aside_at: Date | null };

/** FOR UPDATE takes the same row lock as closing a bill (billing/session.ts), see chooseBill. */
export const lockTableBills = (tx: Tx, tableId: string) => tx.$queryRaw<OpenBill[]>`
  SELECT id, set_aside_at FROM table_sessions
  WHERE table_id = ${tableId}::uuid AND status = 'open' AND NOT is_pickup ORDER BY opened_at, id FOR UPDATE`;

/** Cancelled orders do not count: a guest told to order again must not land on the bill they were taken off. */
async function sortBills(tx: Tx, bills: OpenBill[], customerId: string) {
  const orders = await tx.order.findMany({
    where: { session_id: { in: bills.map((b) => b.id) }, status: { not: "cancelled" } },
    orderBy: { created_at: "desc" },
    select: { session_id: true, customer_id: true },
  });
  const current = bills.find((b) => !b.set_aside_at) ?? null;
  const mine = orders.filter((o) => o.customer_id === customerId).map((o) => o.session_id);
  return {
    current,
    inUse: !!current && orders.some((o) => o.session_id === current.id),
    onCurrent: !!current && mine.includes(current.id),
    /** The bill set aside that this phone last ordered on. */
    own: mine.find((id) => id !== current?.id) ?? null,
  };
}

/**
 * Needs lockShopOrders. If staff are closing a bill right now, the lock waits and then no longer finds
 * it, so the order starts a new one. If the order gets the lock first, the close waits and then
 * refuses, because an order is in the kitchen.
 */
export async function chooseBill(tx: Tx, shopId: string, tableId: string, customerId: string, party?: Party): Promise<{ id: string; set_aside: string | null }> {
  const { current, inUse, onCurrent, own } = await sortBills(tx, await lockTableBills(tx, tableId), customerId);
  if (current && (onCurrent || (inUse && party === "join"))) return { id: current.id, set_aside: null };
  if (own && party === "own") return { id: own, set_aside: null };
  if (party !== "new" && (inUse || own)) {
    throw new WhoseBill([...(own ? ["own" as const] : []), ...(inUse ? ["join" as const] : []), "new"]);
  }
  if (current && !inUse) return { id: current.id, set_aside: null }; // everything on it was cancelled
  if (current) await tx.tableSession.update({ where: { id: current.id }, data: { set_aside_at: new Date() } });
  const s = await tx.tableSession.create({ data: { shop_id: shopId, table_id: tableId } });
  return { id: s.id, set_aside: current?.id ?? null };
}

/** The bill to show on the menu: this phone's own if it was set aside, otherwise the table's current one. */
export async function billToShow(tx: Tx, tableId: string, customerId: string): Promise<string | null> {
  const open = await tx.tableSession.findMany({ where: { table_id: tableId, status: "open", is_pickup: false }, orderBy: { opened_at: "asc" }, select: { id: true, set_aside_at: true } });
  if (!open.length) return null;
  const { current, onCurrent, own } = await sortBills(tx, open, customerId);
  return onCurrent ? current!.id : (own ?? current?.id ?? null);
}

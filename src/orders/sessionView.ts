import type { Order, OrderItem, Prisma } from "@prisma/client";
import type { Tx } from "../db/tenant.js";
import { totals } from "../lib/money.js";

export type SessionView = {
  session_id: string;
  orders: (Order & { items: OrderItem[] })[];
  subtotal: Prisma.Decimal;
  gst: Prisma.Decimal;
  total: Prisma.Decimal;
};

/**
 * The running bill for a table session: every order with its lines, and totals over the orders
 * that are not cancelled. Shown to the customer on every page: the customer is the auditor.
 */
export async function loadSessionView(tx: Tx, sessionId: string, pricesIncludeGst: boolean): Promise<SessionView> {
  const orders = await tx.order.findMany({
    where: { session_id: sessionId },
    orderBy: { created_at: "asc" },
    include: { items: { orderBy: { name_snapshot: "asc" } } },
  });
  const live = orders.filter((o) => o.status !== "cancelled").flatMap((o) => o.items);
  return { session_id: sessionId, orders, ...totals(live, pricesIncludeGst) };
}

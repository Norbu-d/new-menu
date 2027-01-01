import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authOf, requireStaffEvenPaused } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { AppError, notFound } from "../lib/errors.js";
import { lockShopOrders } from "../orders/create.js";
import { lockTableBills } from "../orders/tableBill.js";
import { SessionParams } from "./schemas.js";

/** Staff side of D-37: set a bill aside when its guests leave the table, and put an order on the right bill. */
const GuestsBody = z.object({ left: z.boolean() });
const MoveBody = z.object({
  /** The bill the staff saw the order on. Anything else means somebody moved it already. */
  from_session_id: z.string().uuid(),
  to: z.union([z.literal("new"), z.string().uuid()]),
});

const closed = () => new AppError("SESSION_CLOSED", 409, "This bill is already closed.");

export async function splitRoutes(app: FastifyInstance): Promise<void> {
  /** left: the bill waits to be paid and the table's next order opens a new one. Not left: a wrong tap, taken back. */
  app.post("/staff/sessions/:id/guests", { preHandler: requireStaffEvenPaused }, async (req) => {
    const auth = authOf(req);
    const { id } = SessionParams.parse(req.params);
    const { left } = GuestsBody.parse(req.body);
    await withTenant(auth.shop_id, async (tx) => {
      await lockShopOrders(tx, auth.shop_id);
      const s = await tx.tableSession.findUnique({ where: { id }, select: { table_id: true, is_pickup: true } });
      if (!s || s.is_pickup) throw notFound("Session");
      const bills = await lockTableBills(tx, s.table_id);
      const bill = bills.find((b) => b.id === id);
      if (!bill) throw closed();
      if (left === !!bill.set_aside_at) return; // tapped twice, or on two tablets
      if (left) {
        const busy = await tx.order.count({ where: { session_id: id, status: { in: ["pending", "preparing"] } } });
        if (busy) throw new AppError("ORDERS_IN_PROGRESS", 409, `${busy} order(s) are still in the kitchen. Serve or cancel them first. If new guests sent them, move them to a new bill.`);
      } else if (bills.some((b) => !b.set_aside_at)) {
        throw new AppError("TABLE_IN_USE", 409, "New guests already have a bill on this table.");
      }
      await tx.tableSession.update({ where: { id }, data: { set_aside_at: left ? new Date() : null } });
    });
    publish(auth.shop_id, { type: "session.updated", session_id: id });
    req.log.info({ session_id: id, left, device_id: auth.device_id }, "guests left the table");
    return { session_id: id, set_aside: left };
  });

  /** Put one order, whatever its stage, on another open bill of the same table. Dishes and prices do not change. */
  app.post("/staff/orders/:id/move", { preHandler: requireStaffEvenPaused }, async (req) => {
    const auth = authOf(req);
    const { id } = SessionParams.parse(req.params);
    const { from_session_id: from, to } = MoveBody.parse(req.body);
    const target = await withTenant(auth.shop_id, async (tx) => {
      await lockShopOrders(tx, auth.shop_id);
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id}::uuid FOR UPDATE`;
      const order = await tx.order.findUnique({ where: { id }, include: { session: { select: { is_pickup: true } } } });
      if (!order || order.session.is_pickup) throw notFound("Order");
      if (order.session_id !== from) throw new AppError("STALE", 409, "This order was already moved to another bill.");
      if (order.status === "cancelled") throw new AppError("ORDER_CANCELLED", 409, "This order is already cancelled.");
      const bills = await lockTableBills(tx, order.table_id);
      const source = bills.find((b) => b.id === from);
      if (!source) throw closed();
      const current = bills.find((b) => !b.set_aside_at);
      const staying = await tx.order.count({ where: { session_id: from, id: { not: id }, status: { not: "cancelled" } } });

      let dest: string;
      if (to !== "new") {
        if (to === from) throw new AppError("SAME_BILL", 409, "The order is already on this bill.");
        if (!bills.some((b) => b.id === to)) throw closed();
        dest = to;
      } else if (current && current.id !== from) {
        dest = current.id; // the new guests' bill was opened a moment ago, on another tablet or by their phone
      } else {
        if (!staying) throw new AppError("ONLY_ORDER", 409, "This is the only order on the bill, so it already has its own bill.");
        if (current) await tx.tableSession.update({ where: { id: from }, data: { set_aside_at: new Date() } });
        dest = (await tx.tableSession.create({ data: { shop_id: auth.shop_id, table_id: order.table_id } })).id;
      }
      await tx.order.update({ where: { id }, data: { session_id: dest } });

      if (!staying) {
        if (await tx.billPayment.count({ where: { session_id: from, removed_at: null } })) {
          throw new AppError("HAS_PAYMENTS", 409, "Part of this bill is already paid. Take the payment off first, then move the order.");
        }
        // Nothing left to pay on the bill it came from. If that was the table's current bill, the guests
        // turned out to be one party after all, so the bill they are on becomes the current one again.
        await tx.tableSession.update({ where: { id: from }, data: { status: "void", closed_at: new Date(), closed_by: auth.user_id } });
        if (current?.id === from) await tx.tableSession.update({ where: { id: dest }, data: { set_aside_at: null } });
      }
      return dest;
    });
    publish(auth.shop_id, { type: "session.updated", session_id: from });
    publish(auth.shop_id, { type: "session.updated", session_id: target });
    req.log.warn({ order_id: id, from, to: target, device_id: auth.device_id }, "order moved to another bill");
    return { order_id: id, session_id: target };
  });
}

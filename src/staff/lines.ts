import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { Prisma, type OrderStatus } from "@prisma/client";
import { authOf, requireStaffEvenPaused } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { AppError, forbidden, notFound } from "../lib/errors.js";
import { lineGst } from "../lib/money.js";
import { returnStock } from "../orders/stock.js";
import { voidIfEmpty } from "../pickup/orders.js";
import { RemoveLineBody, RemoveLineParams } from "./schemas.js";

/**
 * Take some or all of one line off an order ("no Coke after all"), without cancelling the rest.
 * Same rules as cancelling a whole order (staff/board.ts): a reason is always required; before
 * the kitchen accepts it is harmless; after accept it is logged with the stage so the owner's
 * Cancellations page shows it; once served only the owner may do it; once the bill is closed it
 * cannot change (a paid bill is reversed with a credit note instead).
 *
 * The line's qty, gst_amount and line_total are recomputed, so every bill, revenue and cash-check
 * total that sums order lines stays right with no change. If every line reaches 0 the order
 * becomes cancelled, with an order_events row like any other cancel.
 */
/** Reason prefix on the order_events row when removing the last items cancels the order; reports skip it (the removals are counted instead). */
export const ALL_REMOVED = "All items removed: ";

type Outcome = { order_id: string; line_id: string; qty_left: number; order_status: OrderStatus; session_id: string; replay: boolean; stage?: OrderStatus };

/** Recompute a line for a new quantity, in the pricing mode it was ordered under. */
export function repriceLine(
  l: { price_snapshot: Prisma.Decimal; gst_rate_snapshot: Prisma.Decimal; line_total: Prisma.Decimal; qty: number },
  newQty: number,
): { gst_amount: Prisma.Decimal; line_total: Prisma.Decimal } {
  // line_total = price x qty when menu prices include GST, price x qty + GST when GST is added.
  const inclusive = l.line_total.equals(l.price_snapshot.mul(l.qty));
  const listed = l.price_snapshot.mul(newQty);
  const gst = lineGst(l.price_snapshot, newQty, l.gst_rate_snapshot, inclusive);
  return { gst_amount: gst, line_total: inclusive ? listed : listed.add(gst) };
}

export async function lineRoutes(app: FastifyInstance): Promise<void> {
  app.post("/staff/orders/:id/lines/:lineId/remove", { preHandler: requireStaffEvenPaused }, async (req) => {
    const auth = authOf(req);
    const { id, lineId } = RemoveLineParams.parse(req.params);
    const body = RemoveLineBody.parse(req.body);

    const out = await withTenant(auth.shop_id, async (tx): Promise<Outcome> => {
      const prior = await tx.orderItemRemoval.findUnique({ where: { id: body.action_id } });
      if (prior) {
        if (prior.order_item_id !== lineId) throw new AppError("ACTION_ID_REUSED", 409, "Action id already used");
        const [o, l] = await Promise.all([
          tx.order.findUniqueOrThrow({ where: { id }, select: { status: true, session_id: true } }),
          tx.orderItem.findUniqueOrThrow({ where: { id: lineId }, select: { qty: true } }),
        ]);
        return { order_id: id, line_id: lineId, qty_left: l.qty, order_status: o.status, session_id: o.session_id, replay: true };
      }

      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id}::uuid FOR UPDATE`;
      const order = await tx.order.findUnique({ where: { id }, include: { session: { select: { status: true, is_pickup: true } }, items: true } });
      if (!order) throw notFound("Order");
      const line = order.items.find((i) => i.id === lineId);
      if (!line) throw notFound("Order line");
      if (order.session.status !== "open") {
        throw new AppError("SESSION_CLOSED", 409, "This table's bill is already closed. A paid bill is refunded with a credit note.");
      }
      if (order.status === "cancelled") throw new AppError("ORDER_CANCELLED", 409, "This order is already cancelled");
      if (order.status === "served" && auth.role !== "owner") {
        throw forbidden("Only the owner can remove items from food that was already served");
      }
      if (body.qty > line.qty) {
        throw new AppError("NOT_ENOUGH", 409, line.qty === 0 ? "This item was already removed" : `Only ${line.qty} left on this line`);
      }

      const left = line.qty - body.qty;
      const now = new Date();
      const priced = repriceLine(line, left);
      await tx.orderItem.update({
        where: { id: lineId },
        data: { qty: left, removed_qty: { increment: body.qty }, ...priced },
      });
      await returnStock(tx, [{ item_id: line.item_id, qty: body.qty, stock_taken: line.stock_taken }]);
      await tx.orderItemRemoval.create({
        data: {
          id: body.action_id,
          shop_id: auth.shop_id,
          order_id: id,
          order_item_id: lineId,
          qty: body.qty,
          value: line.line_total.sub(priced.line_total),
          reason: body.reason,
          order_status: order.status,
          actor_user_id: auth.user_id,
          device_id: auth.device_id,
          created_at: now,
        },
      });

      let status: OrderStatus = order.status;
      const nothingLeft = order.items.every((i) => (i.id === lineId ? left : i.qty) === 0);
      if (nothingLeft) {
        status = "cancelled";
        await tx.order.update({ where: { id }, data: { status, completed_at: now } });
        await tx.orderEvent.create({
          data: {
            id: randomUUID(),
            shop_id: auth.shop_id,
            order_id: id,
            from_status: order.status,
            to_status: "cancelled",
            actor_user_id: auth.user_id,
            device_id: auth.device_id,
            reason: `${ALL_REMOVED}${body.reason}`.slice(0, 200),
            created_at: now,
          },
        });
        if (order.session.is_pickup) await voidIfEmpty(tx, order.session_id, auth.user_id);
      }
      return { order_id: id, line_id: lineId, qty_left: left, order_status: status, session_id: order.session_id, replay: false, stage: order.status };
    });

    if (!out.replay) {
      publish(auth.shop_id, { type: "order.items", order_id: id });
      publish(auth.shop_id, { type: "session.updated", session_id: out.session_id });
      req.log[out.stage === "pending" ? "info" : "warn"](
        { order_id: id, line_id: lineId, qty: body.qty, qty_left: out.qty_left, stage: out.stage, order_status: out.order_status, device_id: auth.device_id },
        "order items removed",
      );
    }
    const { stage: _stage, ...res } = out;
    return res;
  });
}

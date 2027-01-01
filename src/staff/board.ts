import type { FastifyInstance } from "fastify";
import type { OrderStatus } from "@prisma/client";
import { authOf, requireStaffEvenPaused } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { AppError, forbidden, notFound } from "../lib/errors.js";
import { isHeld } from "../orders/drinksFirst.js";
import { returnStock } from "../orders/stock.js";
import { refuseOnTableBoard, voidIfEmpty } from "../pickup/orders.js";
import { TransitionBody, TransitionParams } from "./schemas.js";
import { sharedSnapshot } from "./snapshot.js";

/**
 * Fulfillment state machine. Settlement is NOT here (D-04).
 * preparing -> cancelled is the skimming signature: it is allowed, but it needs a reason and is
 * recorded with from_status = 'preparing' so Phase 6 counts it apart from a harmless pre-accept cancel.
 * served -> cancelled (food out, money maybe pocketed) is owner-only.
 */
const ALLOWED: Record<OrderStatus, OrderStatus[]> = {
  pending: ["preparing", "cancelled"],
  preparing: ["served", "cancelled"],
  served: ["cancelled"],
  cancelled: [],
};

type Outcome =
  | { kind: "ok"; status: OrderStatus; session_id: string; replay: boolean }
  | { kind: "stale"; current: OrderStatus };

export async function boardRoutes(app: FastifyInstance): Promise<void> {
  app.get("/staff/snapshot", { preHandler: requireStaffEvenPaused }, async (req) => sharedSnapshot(authOf(req).shop_id));

  app.post("/staff/orders/:id/transition", { preHandler: requireStaffEvenPaused }, async (req, reply) => {
    const auth = authOf(req);
    const { id } = TransitionParams.parse(req.params);
    const body = TransitionBody.parse(req.body);

    if (!ALLOWED[body.from].includes(body.to)) {
      throw new AppError("INVALID_TRANSITION", 409, `Cannot move an order from ${body.from} to ${body.to}`);
    }
    if (body.from === "served" && auth.role !== "owner") {
      throw forbidden("Only the owner can cancel an order that was already served");
    }

    const out = await withTenant(auth.shop_id, async (tx): Promise<Outcome> => {
      // Replay of an action this device already synced (offline queue retry): report success.
      const prior = await tx.orderEvent.findUnique({ where: { id: body.action_id } });
      if (prior) {
        if (prior.order_id !== id) throw new AppError("ACTION_ID_REUSED", 409, "Action id already used");
        const o = await tx.order.findUniqueOrThrow({ where: { id } });
        return { kind: "ok", status: o.status, session_id: o.session_id, replay: true };
      }

      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id}::uuid FOR UPDATE`;
      const order = await tx.order.findUnique({ where: { id }, include: { session: { select: { status: true, is_pickup: true } } } });
      if (!order) throw notFound("Order");
      if (order.session.is_pickup) refuseOnTableBoard(body.to);
      if (order.session.status !== "open") {
        throw new AppError("SESSION_CLOSED", 409, "This table's bill is already closed");
      }
      if (order.status !== body.from) return { kind: "stale", current: order.status };

      const now = new Date();
      await tx.order.update({
        where: { id },
        data: {
          status: body.to,
          ...(body.to === "preparing" ? { accepted_at: now } : {}),
          ...(body.to === "preparing" && isHeld(order) ? { food_asked_at: now } : {}), // staff started food that was on hold (D-41)
          ...(body.to === "served" || body.to === "cancelled" ? { completed_at: now } : {}),
        },
      });
      if (body.to === "cancelled") await returnStock(tx, await tx.orderItem.findMany({ where: { order_id: id } }));
      await tx.orderEvent.create({
        data: {
          id: body.action_id,
          shop_id: auth.shop_id,
          order_id: id,
          from_status: body.from,
          to_status: body.to,
          actor_user_id: auth.user_id,
          device_id: auth.device_id,
          reason: body.reason ?? null,
          created_at: now,
        },
      });
      if (order.session.is_pickup) await voidIfEmpty(tx, order.session_id, auth.user_id);
      return { kind: "ok", status: body.to, session_id: order.session_id, replay: false };
    });

    if (out.kind === "stale") {
      return reply.status(409).send({
        error: { code: "STALE", message: `This order is already ${out.current}`, current: out.current },
      });
    }
    if (!out.replay) {
      publish(auth.shop_id, { type: "order.status", order_id: id, from: body.from, to: body.to });
      publish(auth.shop_id, { type: "session.updated", session_id: out.session_id });
      const level = body.to === "cancelled" && body.from !== "pending" ? "warn" : "info";
      req.log[level]({ order_id: id, from: body.from, to: body.to, device_id: auth.device_id }, "order transition");
    }
    return { order_id: id, status: out.status, replay: out.replay, saved_at: new Date().toISOString() }; // server clock, to compare with a snapshot's server_time
  });
}

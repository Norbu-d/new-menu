import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { OrderStatus } from "@prisma/client";
import { authOf, requireStaffEvenPaused } from "../auth/guard.js";
import { computeBill } from "../billing/compute.js";
import { issueBill } from "../billing/session.js";
import { withTenant, type Tx } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import type { InvoiceDoc } from "../invoices/document.js";
import { AppError, notFound } from "../lib/errors.js";
import { returnStock } from "../orders/stock.js";
import { pickupSettings, voidIfEmpty } from "./orders.js";
import { notifyReady } from "./push.js";
import { CancelBody, OrderParams, PayBody } from "./schemas.js";

/**
 * Staff steps for pickup orders, and Ready / Call again for both kinds of order.
 * The order row is locked first, then its bill, as everywhere else. A step already done answers ok, so a
 * tap repeated after a lost reply does nothing twice. These steps need a connection and are not queued.
 */
type Auth = ReturnType<typeof authOf>;

async function lockOrder(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id}::uuid FOR UPDATE`;
  const o = await tx.order.findUnique({ where: { id }, include: { session: { include: { credit_note: { select: { id: true } } } }, pickup: true, call: true, items: true, phone: { select: { kind: true } } } });
  if (!o) throw notFound("Order");
  return o;
}
type Locked = Awaited<ReturnType<typeof lockOrder>>;
const pickupOf = (o: Locked) => {
  if (!o.pickup) throw notFound("Pickup order");
  return o.pickup;
};
/** Guests who ordered by phone to eat in have no bill of their own to pay or collect: first they get a table (D-38). */
const needsTable = (o: Locked) => {
  if (o.pickup && o.phone?.kind === "eat_in") throw new AppError("NEEDS_TABLE", 409, "These guests eat in. Choose their table first.");
};
const gone = (o: Locked) => new AppError("STALE", 409, `This order is already ${o.status === "served" ? "collected" : o.status}`);

async function move(tx: Tx, auth: Auth, o: Locked, to: OrderStatus, reason: string | null = null): Promise<void> {
  const now = new Date();
  await tx.order.update({ where: { id: o.id }, data: { status: to, ...(to === "preparing" ? { accepted_at: now } : { completed_at: now }) } });
  await tx.orderEvent.create({
    data: { id: randomUUID(), shop_id: auth.shop_id, order_id: o.id, from_status: o.status, to_status: to, actor_user_id: auth.user_id, device_id: auth.device_id, reason, created_at: now },
  });
}

export async function pickupStaffRoutes(app: FastifyInstance): Promise<void> {
  /** Runs one step; it returns false when there was nothing left to do. */
  const step = async <T>(req: FastifyRequest, name: string, run: (tx: Tx, auth: Auth, o: Locked) => Promise<T | false>): Promise<T | false> => {
    const auth = authOf(req);
    const { id } = OrderParams.parse(req.params);
    const out = await withTenant(auth.shop_id, async (tx) => run(tx, auth, await lockOrder(tx, id)));
    if (out !== false) {
      publish(auth.shop_id, { type: "order.called", order_id: id });
      req.log.info({ order_id: id, step: name, device_id: auth.device_id }, "pickup step");
    }
    return out;
  };

  /** Not awaited: the board answers at once, whatever the phone network does. */
  const notify = (req: FastifyRequest) => void notifyReady(authOf(req).shop_id, OrderParams.parse(req.params).id, req.log);

  app.post("/staff/pickup/:id/accept", { preHandler: requireStaffEvenPaused }, async (req) => {
    const done = await step(req, "accept", async (tx, auth, o) => {
      const p = pickupOf(o);
      if (o.status === "preparing") return false;
      if (o.status !== "pending") throw gone(o);
      if (p.pay_first && o.session.status !== "paid") throw new AppError("NOT_PAID", 409, "This order is paid first. Take the payment, then start it.");
      await move(tx, auth, o, "preparing");
      return true;
    });
    return { ok: true, replay: !done };
  });

  /** Ready: the guest's phone rings and the counter screen shows it. Table orders only where the shop chose so. */
  app.post("/staff/orders/:id/ready", { preHandler: requireStaffEvenPaused }, async (req) => {
    const done = await step(req, "ready", async (tx, auth, o) => {
      if (o.call) return false;
      needsTable(o);
      if (!o.pickup && !(await pickupSettings(tx, auth.shop_id))?.ring_tables) throw new AppError("RING_OFF", 409, "Calling guests is off for tables. Tap Served instead.");
      if (o.status === "pending") throw new AppError("NOT_ACCEPTED", 409, "Accept the order first.");
      if (o.status !== "preparing") throw gone(o);
      await tx.orderCall.create({ data: { order_id: o.id, shop_id: auth.shop_id, ready_at: new Date() } });
      return true;
    });
    if (done) notify(req);
    return { ok: true, replay: !done };
  });

  app.post("/staff/orders/:id/call", { preHandler: requireStaffEvenPaused }, async (req) => {
    await step(req, "call again", async (tx, _auth, o) => {
      if (o.status !== "preparing" || !o.call) throw o.status === "preparing" ? new AppError("NOT_READY", 409, "Tap Ready first.") : gone(o);
      await tx.orderCall.update({ where: { order_id: o.id }, data: { calls: { increment: 1 } } });
      return true;
    });
    notify(req);
    return { ok: true };
  });

  /**
   * Record the payment, before or at pickup, and issue the receipt. If the food is ready, paying is also
   * collecting: one tap finishes the order and frees the name. The app never takes money itself (D-01).
   */
  app.post("/staff/pickup/:id/pay", { preHandler: requireStaffEvenPaused }, async (req) => {
    const b = PayBody.parse(req.body);
    let doc: InvoiceDoc | null = null;
    const out = await step(req, "paid", async (tx, auth, o) => {
      const p = pickupOf(o);
      needsTable(o);
      if (o.session.status === "paid") {
        doc = o.session.bill_snapshot as unknown as InvoiceDoc;
        return false;
      }
      if (o.status === "cancelled" || o.session.status !== "open") throw gone(o);
      const total = computeBill(o.items, await tx.shop.findUniqueOrThrow({ where: { id: auth.shop_id } })).total;
      if (!total.equals(b.expected_total)) throw new AppError("PRICE_CHANGED", 409, `The total is now Nu ${total.toFixed(2)}. Check it with the guest and take payment again.`);
      const collected = o.status === "preparing" && !!o.call;
      if (collected) await move(tx, auth, o, "served");
      doc = await issueBill(tx, auth, o.session_id, b, { pickup: `#${o.short_code} ${p.name}` });
      return { collected };
    });
    return { document: doc, collected: out ? out.collected : false, replay: !out };
  });

  /** Hand over an order that was paid before. */
  app.post("/staff/pickup/:id/collect", { preHandler: requireStaffEvenPaused }, async (req) => {
    const done = await step(req, "collected", async (tx, auth, o) => {
      pickupOf(o);
      if (o.status === "served") return false;
      if (o.status !== "preparing") throw gone(o);
      if (o.session.status !== "paid") throw new AppError("NOT_PAID", 409, "This order is not paid yet.");
      await move(tx, auth, o, "served");
      return true;
    });
    return { ok: true, replay: !done };
  });

  /** Also "nobody came": after Accept it shows on the owner's Cancellations page like any late cancel. */
  app.post("/staff/pickup/:id/cancel", { preHandler: requireStaffEvenPaused }, async (req) => {
    const { reason } = CancelBody.parse(req.body);
    const done = await step(req, "cancel", async (tx, auth, o) => {
      pickupOf(o);
      if (o.status === "cancelled") return false;
      if (o.status === "served") throw gone(o);
      if (o.session.status === "paid" && !o.session.credit_note) {
        throw new AppError("ALREADY_PAID", 409, "This order is paid. The owner refunds the bill on the Orders page first, then it can be cancelled here.");
      }
      await move(tx, auth, o, "cancelled", reason);
      await returnStock(tx, o.items);
      await voidIfEmpty(tx, o.session_id, auth.user_id);
      return true;
    });
    return { ok: true, replay: !done };
  });
}

import type { FastifyInstance, FastifyReply } from "fastify";
import { Prisma } from "@prisma/client";
import { authOf, requireStaff, requireStaffEvenPaused } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { AppError } from "../lib/errors.js";
import { WhoseBill } from "../orders/tableBill.js";
import { CancelBody } from "../pickup/schemas.js";
import { cancelPhoneOrder, savePhoneOrder, seatPhoneOrder, startPhoneOrder } from "./orders.js";
import { PhoneOrderBody, PhoneParams, SeatBody, StartBody } from "./schemas.js";

/** Staff only: nothing here is reachable by a guest. All of it needs a connection and is not queued. */
export async function phoneRoutes(app: FastifyInstance): Promise<void> {
  /** The table has an unpaid bill: the board asks whose it is and sends the same request with the answer. */
  const orAsk = async (reply: FastifyReply, run: () => Promise<object>) => {
    try {
      return await run();
    } catch (err) {
      if (err instanceof WhoseBill) return reply.status(409).send({ error: { code: err.code, message: "This table has an unpaid bill." } });
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new AppError("RETRY", 409, "Please try again.");
      throw err;
    }
  };

  app.put("/staff/phone-orders/:id", { preHandler: requireStaff }, async (req, reply) => {
    const auth = authOf(req);
    const { id } = PhoneParams.parse(req.params);
    const body = PhoneOrderBody.parse(req.body);
    return orAsk(reply, async () => {
      await withTenant(auth.shop_id, (tx) => savePhoneOrder(tx, auth, id, body));
      publish(auth.shop_id, { type: "phone.updated", phone_order_id: id });
      req.log.info({ phone_order_id: id, kind: body.kind, device_id: auth.device_id }, "phone order saved");
      return { id };
    });
  });

  app.post("/staff/phone-orders/:id/start", { preHandler: requireStaff }, async (req, reply) => {
    const auth = authOf(req);
    const { id } = PhoneParams.parse(req.params);
    const b = StartBody.parse(req.body ?? {});
    return orAsk(reply, async () => {
      const out = await withTenant(auth.shop_id, (tx) => startPhoneOrder(tx, auth, id, b.table_id ? { table_id: b.table_id, party: b.party } : null));
      if (!out.replay) {
        publish(auth.shop_id, { type: "order.status", order_id: out.order_id, from: "pending", to: "preparing" });
        req.log.info({ phone_order_id: id, order_id: out.order_id, device_id: auth.device_id }, "phone order started");
      }
      return out;
    });
  });

  app.post("/staff/orders/:id/seat", { preHandler: requireStaffEvenPaused }, async (req, reply) => {
    const auth = authOf(req);
    const { id } = PhoneParams.parse(req.params);
    const body = SeatBody.parse(req.body);
    return orAsk(reply, async () => {
      const out = await withTenant(auth.shop_id, (tx) => seatPhoneOrder(tx, auth, id, body));
      if (!out.replay) {
        publish(auth.shop_id, { type: "order.called", order_id: id });
        req.log.info({ order_id: id, table_id: body.table_id, device_id: auth.device_id }, "phone order seated");
      }
      return { ok: true, ...out };
    });
  });

  app.post("/staff/phone-orders/:id/cancel", { preHandler: requireStaffEvenPaused }, async (req) => {
    const auth = authOf(req);
    const { id } = PhoneParams.parse(req.params);
    const { reason } = CancelBody.parse(req.body);
    const out = await withTenant(auth.shop_id, (tx) => cancelPhoneOrder(tx, auth, id, reason));
    if (!out.replay) {
      publish(auth.shop_id, { type: "phone.updated", phone_order_id: id });
      req.log.info({ phone_order_id: id, device_id: auth.device_id }, "phone order cancelled");
    }
    return { ok: true, ...out };
  });
}

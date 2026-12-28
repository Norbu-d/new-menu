import type { FastifyInstance } from "fastify";
import type { MenuItem, Shop } from "@prisma/client";
import { randomBytes, randomUUID } from "node:crypto";
import { authOf, requireStaff } from "../auth/guard.js";
import { computeBill } from "../billing/compute.js";
import { issueBill } from "../billing/session.js";
import { withTenant, type Tx } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import type { InvoiceDoc } from "../invoices/document.js";
import { AppError } from "../lib/errors.js";
import { addOrder, loadOrderable, lockShopOrders, mergeLines, orderLine } from "../orders/create.js";
import { CounterQuoteBody, CounterSaleBody } from "./schemas.js";

/**
 * Counter sale (D-31): fridge drinks and shelf snacks, paid on the spot. Stored as one served order on
 * a hidden "Counter" table whose bill is opened and closed in the same transaction, so it gets a normal
 * serial and lands in served revenue, the payment split and the day's variance like any other bill.
 */
async function counterTable(tx: Tx, shopId: string): Promise<{ id: string; label: string }> {
  const found = await tx.table.findFirst({ where: { is_counter: true, is_pickup: false }, select: { id: true, label: true } });
  if (found) return found;
  // The caller holds the shop's order lock, so only one request gets here. An owner may already have a "Counter" table.
  const taken = new Set((await tx.table.findMany({ select: { label: true } })).map((t) => t.label));
  let label = "Counter";
  for (let n = 1; taken.has(label); n++) label = n === 1 ? "Counter sale" : `Counter sale ${n}`;
  return tx.table.create({ data: { shop_id: shopId, label, token: randomBytes(12).toString("base64url"), is_counter: true, active: false }, select: { id: true, label: true } });
}

function quote(shop: Shop, lines: ReturnType<typeof mergeLines>, byId: Map<string, MenuItem>) {
  return computeBill(lines.map((l) => orderLine(shop, byId.get(l.item_id)!, l)), shop);
}

export async function counterRoutes(app: FastifyInstance): Promise<void> {
  /** What the guest will pay, service charge, GST and rounding included. Writes nothing. */
  app.post("/staff/counter-sales/quote", { preHandler: requireStaff }, async (req) => {
    const { shop_id } = authOf(req);
    const lines = mergeLines(CounterQuoteBody.parse(req.body).items);
    return withTenant(shop_id, async (tx) => {
      const shop = await tx.shop.findUniqueOrThrow({ where: { id: shop_id } });
      const bill = quote(shop, lines, await loadOrderable(tx, lines));
      return { total: bill.total.toFixed(2), service_charge: bill.service_charge.toFixed(2) };
    });
  });

  app.post("/staff/counter-sales", { preHandler: requireStaff }, async (req, reply) => {
    const auth = authOf(req);
    const b = CounterSaleBody.parse(req.body);
    const lines = mergeLines(b.items);
    const out = await withTenant(auth.shop_id, async (tx) => {
      await lockShopOrders(tx, auth.shop_id);
      // The same sale sent twice (a dropped reply): hand back the bill already issued.
      const prior = await tx.order.findUnique({ where: { shop_id_client_ref: { shop_id: auth.shop_id, client_ref: b.client_ref } }, include: { session: true } });
      if (prior) {
        if (prior.session.status !== "paid" || !prior.session.bill_snapshot) throw new AppError("CLIENT_REF_REUSED", 409, "This sale was already used for something else. Start a new sale.");
        return { replay: true, session_id: prior.session_id, order_id: prior.id, short_code: prior.short_code, doc: prior.session.bill_snapshot as unknown as InvoiceDoc };
      }
      const shop = await tx.shop.findUniqueOrThrow({ where: { id: auth.shop_id } });
      const byId = await loadOrderable(tx, lines);
      const total = quote(shop, lines, byId).total;
      // The money was asked for before this request: if a price moved in between, ask again.
      if (!total.equals(b.expected_total)) throw new AppError("PRICE_CHANGED", 409, `The total is now Nu ${total.toFixed(2)}. Check it with the guest and take payment again.`);

      const table = await counterTable(tx, auth.shop_id);
      const session = await tx.tableSession.create({ data: { shop_id: auth.shop_id, table_id: table.id } });
      const now = new Date();
      const order = await addOrder(tx, shop, { tableId: table.id, sessionId: session.id, clientRef: b.client_ref, lines, byId, served: now });
      await tx.orderEvent.create({
        data: { id: randomUUID(), shop_id: auth.shop_id, order_id: order.id, from_status: null, to_status: "served", actor_user_id: auth.user_id, device_id: auth.device_id, reason: "counter sale", created_at: now },
      });
      const doc = await issueBill(tx, auth, session.id, { payment_method: b.payment_method, payment_app: b.payment_app });
      return { replay: false, session_id: session.id, order_id: order.id, short_code: order.short_code, doc };
    });
    if (!out.replay) {
      publish(auth.shop_id, { type: "session.updated", session_id: out.session_id });
      req.log.info({ session_id: out.session_id, number: out.doc.number, total: out.doc.total, payment_method: b.payment_method, device_id: auth.device_id }, "counter sale");
    }
    return reply.status(out.replay ? 200 : 201).send({ session_id: out.session_id, short_code: out.short_code, document: out.doc });
  });
}

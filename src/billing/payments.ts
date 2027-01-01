import type { FastifyInstance } from "fastify";
import type { BillPayment, Prisma } from "@prisma/client";
import { authOf, requireStaffEvenPaused } from "../auth/guard.js";
import { withTenant, type Tx } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import type { InvoiceDoc } from "../invoices/document.js";
import { AppError, notFound } from "../lib/errors.js";
import { ZERO } from "../lib/money.js";
import { paidByLabel } from "./paymentApps.js";
import { PaymentBody, PaymentParams, SessionParams } from "./schemas.js";
import { billToPay, issueBill } from "./session.js";

/**
 * One bill, several payments (D-39): half cash and half online, or friends who each pay their own way.
 * Payments are added until nothing is left to pay; the last one issues the one receipt.
 */
export const activePayments = (tx: Tx, sessionId: string) =>
  tx.billPayment.findMany({ where: { session_id: sessionId, removed_at: null }, orderBy: [{ created_at: "asc" }, { id: "asc" }] });

export const paidSum = (rows: { amount: Prisma.Decimal }[]) => rows.reduce((a, p) => a.add(p.amount), ZERO);

export const paymentView = (p: BillPayment) => ({
  id: p.id, amount: p.amount.toFixed(2), payment_method: p.payment_method, payment_app: p.payment_app, label: paidByLabel(p.payment_method, p.payment_app),
});

export async function paymentRoutes(app: FastifyInstance): Promise<void> {
  app.post("/staff/sessions/:id/payments", { preHandler: requireStaffEvenPaused }, async (req, reply) => {
    const auth = authOf(req);
    const { id } = SessionParams.parse(req.params);
    const b = PaymentBody.parse(req.body);
    const out = await withTenant(auth.shop_id, async (tx) => {
      await tx.$queryRaw`SELECT id FROM table_sessions WHERE id = ${id}::uuid FOR UPDATE`;
      const view = async (document: InvoiceDoc | null, replay: boolean) => {
        const rows = await activePayments(tx, id);
        const total = document ? document.total : (await billToPay(tx, auth.shop_id, id)).bill.total.toFixed(2);
        return { replay, document, total, due: paidSum(rows).neg().add(total).toFixed(2), payments: rows.map(paymentView) };
      };
      // The same payment sent twice (a dropped reply) is taken once.
      const prior = await tx.billPayment.findUnique({ where: { id: b.id }, include: { session: { select: { status: true, bill_snapshot: true } } } });
      if (prior) {
        if (prior.session_id !== id || prior.removed_at) throw new AppError("PAYMENT_ID_REUSED", 409, "This payment was already used. Start again.");
        return view(prior.session.status === "paid" ? (prior.session.bill_snapshot as unknown as InvoiceDoc) : null, true);
      }

      const { bill } = await billToPay(tx, auth.shop_id, id);
      const due = bill.total.sub(paidSum(await activePayments(tx, id)));
      // Staff told the guest an amount before this request: if the bill moved in between, they look again.
      if (!due.equals(b.due)) throw new AppError("DUE_CHANGED", 409, `The amount left to pay is now Nu ${due.toFixed(2)}. Check the bill and try again.`);
      if (due.lessThan(b.amount)) throw new AppError("TOO_MUCH", 409, `Only Nu ${due.toFixed(2)} is left to pay.`);
      const pay = { payment_method: b.payment_method, payment_app: b.payment_app, due: b.due };
      if (due.equals(b.amount)) return view(await issueBill(tx, auth, id, pay, { paymentId: b.id }), false);
      await tx.billPayment.create({
        data: { id: b.id, shop_id: auth.shop_id, session_id: id, amount: b.amount, payment_method: b.payment_method, payment_app: b.payment_app, created_by: auth.user_id, device_id: auth.device_id },
      });
      return view(null, false);
    });
    if (!out.replay) {
      publish(auth.shop_id, { type: "session.updated", session_id: id });
      req.log.info({ session_id: id, payment_id: b.id, amount: b.amount, payment_method: b.payment_method, payment_app: b.payment_app, due: out.due, device_id: auth.device_id }, "part payment taken");
    }
    const { replay, ...body } = out;
    return reply.status(replay ? 200 : 201).send(body);
  });

  /** Take a payment off an open bill: a wrong tap, or money given back. The row stays, marked. */
  app.post("/staff/sessions/:id/payments/:paymentId/remove", { preHandler: requireStaffEvenPaused }, async (req) => {
    const auth = authOf(req);
    const { id, paymentId } = PaymentParams.parse(req.params);
    await withTenant(auth.shop_id, async (tx) => {
      await tx.$queryRaw`SELECT id FROM table_sessions WHERE id = ${id}::uuid FOR UPDATE`;
      const p = await tx.billPayment.findUnique({ where: { id: paymentId }, include: { session: { select: { status: true } } } });
      if (!p || p.session_id !== id) throw notFound("Payment");
      if (p.session.status !== "open") throw new AppError("ALREADY_CLOSED", 409, "This bill is already closed. The owner can reverse it with a credit note.");
      if (p.removed_at) return; // tapped twice
      await tx.billPayment.update({ where: { id: paymentId }, data: { removed_at: new Date(), removed_by: auth.user_id } });
    });
    publish(auth.shop_id, { type: "session.updated", session_id: id });
    req.log.warn({ session_id: id, payment_id: paymentId, device_id: auth.device_id }, "part payment taken off");
    return { payment_id: paymentId, removed: true };
  });
}

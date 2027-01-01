import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Prisma, Shop } from "@prisma/client";
import { authOf, requireOwner, requireStaffEvenPaused } from "../auth/guard.js";
import { withTenant, type Tx } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { AppError, notFound } from "../lib/errors.js";
import { buildDoc, creditNoteDoc, type InvoiceDoc } from "../invoices/document.js";
import { renderEscPos, renderPdf } from "../invoices/render.js";
import { formatSerial, nextSerial } from "../invoices/serial.js";
import { computeBill } from "./compute.js";
import { activePayments, paidSum } from "./payments.js";
import { paidByLabel } from "./paymentApps.js";
import { CloseBody, CreditNoteBody, SessionParams, VoidBody } from "./schemas.js";

/**
 * Settlement (D-04: separate from fulfillment). A session is billed from its SERVED lines.
 * Closing = compute totals + (if GST-registered) take the next gapless serial + mark paid, all in ONE
 * transaction (D-11). The issued document is frozen in bill_snapshot; reprints render that snapshot.
 * After close, the table's next order opens a fresh session (orders/tableBill.ts joins only `open`).
 * A bill set aside for new guests (D-37) is still `open` and is paid here like any other.
 */
const lockSession = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM table_sessions WHERE id = ${id}::uuid FOR UPDATE`;

async function loadSession(tx: Tx, id: string) {
  return tx.tableSession.findUnique({
    where: { id },
    include: { table: { select: { label: true } }, orders: { include: { items: true } }, credit_note: true, part_payments: { where: { removed_at: null }, orderBy: [{ created_at: "asc" }, { id: "asc" }] } },
  });
}
type LoadedSession = NonNullable<Awaited<ReturnType<typeof loadSession>>>;

const inKitchen = (s: LoadedSession) => s.orders.filter((o) => o.status === "pending" || o.status === "preparing").length;
const servedLines = (s: LoadedSession) => s.orders.filter((o) => o.status === "served").flatMap((o) => o.items);

/** The numbers guests and kitchen know the orders by, oldest first. Like the lines, only served orders: cancelled ones and ones still cooking are not on the bill. */
const orderNumbers = (s: LoadedSession) =>
  s.orders.filter((o) => o.status === "served").sort((a, b) => a.created_at.getTime() - b.created_at.getTime()).map((o) => o.short_code);

/** The document for any session: frozen snapshot once paid, a live proforma while open. */
function docFor(s: LoadedSession, shop: Shop): InvoiceDoc {
  if (s.status === "paid" && s.bill_snapshot) {
    const doc = s.bill_snapshot as unknown as InvoiceDoc;
    // Bills issued before order numbers were printed: add them to the reprint only, never to the stored bill.
    return doc.orders || doc.pickup || s.is_pickup ? doc : { ...doc, orders: orderNumbers(s) };
  }
  if (s.status === "void") throw new AppError("SESSION_VOID", 409, "This table session was voided; there is no bill.");
  return buildDoc({
    kind: "proforma",
    shop,
    table: s.table.label,
    orders: orderNumbers(s),
    bill: computeBill(servedLines(s), shop),
    number: null,
    issuedAt: new Date(),
    paymentMethod: null,
    payments: s.part_payments,
    inKitchen: inKitchen(s),
  });
}

function creditDocFor(s: LoadedSession, prefix: string): InvoiceDoc {
  const cn = s.credit_note;
  if (!cn || !s.bill_snapshot) throw notFound("Credit note");
  return creditNoteDoc(s.bill_snapshot as unknown as InvoiceDoc, {
    number: cn.serial != null ? formatSerial(prefix, cn.serial, "credit") : null,
    issuedAt: cn.issued_at,
    reason: cn.reason,
  });
}

function sendDoc(reply: FastifyReply, doc: InvoiceDoc, format: "json" | "pdf" | "escpos") {
  const name = (doc.number ?? `${doc.kind}-table-${doc.table}`).replace(/[^A-Za-z0-9_-]/g, "_");
  if (format === "pdf") {
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${name}.pdf"`).send(renderPdf(doc));
  }
  if (format === "escpos") {
    return reply.header("content-type", "application/octet-stream").header("content-disposition", `attachment; filename="${name}.bin"`).send(renderEscPos(doc));
  }
  return { document: doc };
}

/** An open bill that can be paid now, and what it comes to. Refuses while food is in the kitchen. */
export async function billToPay(tx: Tx, shopId: string, id: string, pickup?: string) {
  const s = await loadSession(tx, id);
  if (!s) throw notFound("Session");
  if (s.status !== "open") throw new AppError("ALREADY_CLOSED", 409, "This bill is already closed");
  const busy = pickup ? 0 : inKitchen(s);
  if (busy) throw new AppError("ORDERS_IN_PROGRESS", 409, `${busy} order(s) are still in the kitchen. Serve or cancel them first.`);
  const lines = pickup ? s.orders.filter((o) => o.status !== "cancelled").flatMap((o) => o.items) : servedLines(s);
  if (!lines.length) throw new AppError("NOTHING_TO_BILL", 409, "Nothing was served on this table. Void the session instead.");

  const shop = await tx.shop.findUniqueOrThrow({ where: { id: shopId } });
  if (shop.gst_registered && !shop.tin) {
    throw new AppError("TIN_MISSING", 409, "The shop is GST-registered but has no TIN. The owner must add it before tax invoices can be issued.");
  }
  return { s, shop, bill: computeBill(lines, shop) };
}

/**
 * Settle one open bill inside the caller's transaction: totals, the next gapless serial, the frozen
 * document. Used by the Bills screen and by counter sales (src/staff/counter.ts).
 * If part was paid already (D-39), the method given here paid the rest. If nothing is left, it is not used.
 */
export async function issueBill(
  tx: Tx, auth: { shop_id: string; user_id: string; device_id?: string | null }, id: string,
  last: Pick<CloseBody, "payment_method" | "payment_app"> & { due?: string },
  /** A pickup order (D-33) may be paid before it is served; its receipt names the guest instead of a table. */
  { pickup, paymentId }: { pickup?: string; paymentId?: string } = {},
): Promise<InvoiceDoc> {
  await lockSession(tx, id);
  const { s, shop, bill } = await billToPay(tx, auth.shop_id, id, pickup);
  const due = bill.total.sub(paidSum(s.part_payments));
  if (last.due != null && !due.equals(last.due)) throw new AppError("DUE_CHANGED", 409, `The amount left to pay is now Nu ${due.toFixed(2)}. Check the bill and try again.`);
  if (due.isNegative()) throw new AppError("OVERPAID", 409, `Nu ${due.neg().toFixed(2)} too much was paid. Give it back and take that payment off the bill first.`);
  const parts = paymentId != null || s.part_payments.length > 0;
  if (parts && !due.isZero()) {
    await tx.billPayment.create({
      data: { id: paymentId ?? randomUUID(), shop_id: auth.shop_id, session_id: id, amount: due, payment_method: last.payment_method, payment_app: last.payment_app, created_by: auth.user_id, device_id: auth.device_id },
    });
  }
  const payments = parts ? await activePayments(tx, id) : [];
  // The bill's own method still says how it was paid when every part was paid the same way.
  const same = new Set(payments.map((p) => paidByLabel(p.payment_method, p.payment_app))).size === 1;
  const { payment_method, payment_app } = !parts ? last : same ? payments[0]! : { payment_method: "other" as const, payment_app: null };
  const serial = shop.gst_registered ? await nextSerial(tx, auth.shop_id, "invoice") : null;
  const now = new Date();
  const issued = buildDoc({
    kind: serial != null ? "tax_invoice" : "bill",
    shop,
    table: s.table.label,
    pickup,
    orders: orderNumbers(s),
    bill,
    number: serial != null ? formatSerial(shop.invoice_prefix, serial) : null,
    issuedAt: now,
    paymentMethod: payment_method,
    paymentApp: payment_app,
    payments,
  });
  await tx.tableSession.update({
    where: { id },
    data: {
      status: "paid",
      closed_at: now,
      paid_at: now,
      payment_method,
      payment_app,
      subtotal: bill.subtotal,
      gst_total: bill.gst_total,
      service_charge: bill.service_charge,
      rounding: bill.rounding,
      total: bill.total,
      invoice_serial: serial,
      closed_by: auth.user_id,
      bill_snapshot: issued as unknown as Prisma.InputJsonValue,
    },
  });
  return issued;
}

export async function billingRoutes(app: FastifyInstance): Promise<void> {
  // Bill / invoice for a session, as JSON, PDF or ESC/POS, both for 80 mm paper. Printable before payment.
  for (const format of ["json", "pdf", "escpos"] as const) {
    const suffix = format === "json" ? "" : `.${format}`;
    app.get(`/staff/sessions/:id/bill${suffix}`, { preHandler: requireStaffEvenPaused }, async (req, reply) => {
      const { shop_id } = authOf(req);
      const { id } = SessionParams.parse(req.params);
      const doc = await withTenant(shop_id, async (tx) => {
        const s = await loadSession(tx, id);
        if (!s) throw notFound("Session");
        return docFor(s, await tx.shop.findUniqueOrThrow({ where: { id: shop_id } }));
      });
      return sendDoc(reply, doc, format);
    });

    app.get(`/owner/sessions/:id/credit-note${suffix}`, { preHandler: requireOwner }, async (req, reply) => {
      const { shop_id } = authOf(req);
      const { id } = SessionParams.parse(req.params);
      const doc = await withTenant(shop_id, async (tx) => {
        const s = await loadSession(tx, id);
        if (!s) throw notFound("Session");
        const shop = await tx.shop.findUniqueOrThrow({ where: { id: shop_id } });
        return creditDocFor(s, shop.invoice_prefix);
      });
      return sendDoc(reply, doc, format);
    });
  }

  /** Take payment and issue the bill / tax invoice. */
  app.post("/staff/sessions/:id/close", { preHandler: requireStaffEvenPaused }, async (req) => {
    const auth = authOf(req);
    const { id } = SessionParams.parse(req.params);
    const pay = CloseBody.parse(req.body);

    const doc = await withTenant(auth.shop_id, (tx) => issueBill(tx, auth, id, pay));

    publish(auth.shop_id, { type: "session.updated", session_id: id });
    req.log.info({ session_id: id, number: doc.number, total: doc.total, payment_method: doc.payment_method, payment_app: doc.payment_app, device_id: auth.device_id }, "session closed");
    return { document: doc };
  });

  /** Close a session with nothing served (walk-out before food, all cancelled). Consumes no serial. */
  app.post("/staff/sessions/:id/void", { preHandler: requireStaffEvenPaused }, async (req) => {
    const auth = authOf(req);
    const { id } = SessionParams.parse(req.params);
    const { reason } = VoidBody.parse(req.body ?? {});
    await withTenant(auth.shop_id, async (tx) => {
      await lockSession(tx, id);
      const s = await loadSession(tx, id);
      if (!s) throw notFound("Session");
      if (s.status !== "open") throw new AppError("ALREADY_CLOSED", 409, "This session is already closed");
      if (inKitchen(s)) throw new AppError("ORDERS_IN_PROGRESS", 409, "Orders are still in the kitchen.");
      if (s.part_payments.length) throw new AppError("HAS_PAYMENTS", 409, "Money was taken for this bill. Give it back and take the payment off first.");
      if (servedLines(s).length) throw new AppError("HAS_SERVED_ITEMS", 409, "Food was served on this table. Close the bill instead.");
      await tx.tableSession.update({ where: { id }, data: { status: "void", closed_at: new Date(), closed_by: auth.user_id } });
    });
    publish(auth.shop_id, { type: "session.updated", session_id: id });
    req.log.warn({ session_id: id, reason, device_id: auth.device_id }, "session voided");
    return { session_id: id, status: "void" };
  });

  /** Reverse an issued bill in full. Owner only. Never deletes or reuses the invoice serial. */
  app.post("/owner/sessions/:id/credit-note", { preHandler: requireOwner }, async (req, reply) => {
    const auth = authOf(req);
    const { id } = SessionParams.parse(req.params);
    const { reason } = CreditNoteBody.parse(req.body);
    const doc = await withTenant(auth.shop_id, async (tx) => {
      await lockSession(tx, id);
      const s = await loadSession(tx, id);
      if (!s) throw notFound("Session");
      if (s.status !== "paid" || !s.bill_snapshot) throw new AppError("NOT_ISSUED", 409, "Only an issued, paid bill can be credited.");
      if (s.credit_note) throw new AppError("ALREADY_CREDITED", 409, "This bill already has a credit note.");
      const shop = await tx.shop.findUniqueOrThrow({ where: { id: auth.shop_id } });
      const serial = s.invoice_serial != null ? await nextSerial(tx, auth.shop_id, "credit") : null;
      const cn = await tx.creditNote.create({
        data: {
          shop_id: auth.shop_id,
          session_id: id,
          serial,
          reason,
          subtotal: s.subtotal,
          gst_total: s.gst_total,
          service_charge: s.service_charge,
          rounding: s.rounding,
          total: s.total,
          issued_by: auth.user_id,
        },
      });
      return creditDocFor({ ...s, credit_note: cn }, shop.invoice_prefix);
    });
    publish(auth.shop_id, { type: "session.updated", session_id: id });
    req.log.warn({ session_id: id, number: doc.number, total: doc.total }, "credit note issued");
    return reply.status(201).send({ document: doc });
  });
}

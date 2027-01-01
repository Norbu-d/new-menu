import type { FastifyInstance } from "fastify";
import { Prisma, type Shop } from "@prisma/client";
import { z } from "zod";
import { authOf, requireOwner, requireStaffEvenPaused } from "../auth/guard.js";
import { withTenant, type Tx } from "../db/tenant.js";
import { businessDate } from "../lib/businessDay.js";
import { AppError, badRequest } from "../lib/errors.js";
import { DateStr, dayRange, money } from "./period.js";
import { appLabel } from "../billing/paymentApps.js";

/**
 * The headline screen (D-19). For one business day:
 *   served revenue = paid bills (net of credit notes issued that day)
 *                  + served food still sitting on open (unbilled) tables
 *   received       = cash declared at the counter + bank apps credited (typed by the owner)
 *   VARIANCE       = received - served revenue      (negative = money missing)
 */
const Amount = z.union([z.number(), z.string()]).transform((v, ctx) => {
  const s = String(v).trim();
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(s)) {
    ctx.addIssue({ code: "custom", message: "Amount must be a positive number with at most 2 decimals" });
    return z.NEVER;
  }
  return new Prisma.Decimal(s);
});

const OwnerEntryBody = z.object({
  bank_credited: Amount.nullable().optional(),
  cash_declared: Amount.nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
});
const CashDeclarationBody = z.object({ amount: Amount });

const ZERO = new Prisma.Decimal(0);

export async function reconcileDay(tx: Tx, shop: Shop, date: string) {
  const { start, end } = dayRange(date, shop.business_day_cutoff);

  const paid = await tx.tableSession.groupBy({
    by: ["payment_method", "payment_app"],
    where: { status: "paid", paid_at: { gte: start, lt: end }, part_payments: { none: { removed_at: null } } },
    _sum: { total: true },
    _count: true,
  });
  // Bills paid in parts (D-39) count by what each payment was, on the day the bill closed like any other.
  // `open`: money already taken today for a bill not finished yet. It is in the drawer or the bank, so it
  // belongs in what those should hold, but the food is still under unbilled.
  const partSums = (session: Prisma.TableSessionWhereInput, created_at?: Prisma.DateTimeFilter) =>
    tx.billPayment.groupBy({ by: ["payment_method", "payment_app"], where: { removed_at: null, created_at, session }, _sum: { amount: true } });
  const shared = { status: "paid" as const, paid_at: { gte: start, lt: end }, part_payments: { some: { removed_at: null } } };
  const parts = await partSums(shared);
  const openParts = await partSums({ status: "open" }, { gte: start, lt: end });
  const byMethod = { cash: ZERO, online: ZERO, other: ZERO };
  // Online bills per bank app, so each bank statement can be checked on its own.
  const byApp = new Map<string, Prisma.Decimal>();
  const bills = paid.reduce((n, p) => n + p._count, 0) + (await tx.tableSession.count({ where: shared }));
  const rows = [...paid.map((p) => ({ ...p, sum: p._sum.total })), ...parts.map((p) => ({ ...p, sum: p._sum.amount }))];
  for (const p of rows) {
    const sum = p.sum ?? ZERO;
    if (!p.payment_method) continue;
    // A legacy "mbob" row (closed before the backfill) is an online payment made with mBoB.
    const online = p.payment_method === "online" || p.payment_method === "mbob";
    const key: keyof typeof byMethod = online ? "online" : p.payment_method === "cash" ? "cash" : "other";
    byMethod[key] = byMethod[key].add(sum);
    if (online) {
      const app = p.payment_method === "mbob" ? "mbob" : (p.payment_app ?? "");
      byApp.set(app, (byApp.get(app) ?? ZERO).add(sum));
    }
  }
  const openCash = openParts.reduce((a, p) => (p.payment_method === "cash" ? a.add(p._sum.amount ?? ZERO) : a), ZERO);
  const openBank = openParts.reduce((a, p) => (p.payment_method === "cash" ? a : a.add(p._sum.amount ?? ZERO)), ZERO);
  const billed = byMethod.cash.add(byMethod.online).add(byMethod.other);
  const onlineApps = [...byApp.entries()]
    .map(([app, total]) => ({ app: app || null, label: appLabel(app) ?? "Online", total: money(total) }))
    .sort((a, b) => Number(b.total) - Number(a.total));
  const credited = (await tx.creditNote.aggregate({ where: { issued_at: { gte: start, lt: end } }, _sum: { total: true } }))._sum.total ?? ZERO;

  // Already inside the billed figures above: shown apart so the owner sees what the counter sold.
  const counter = await tx.tableSession.aggregate({
    where: { status: "paid", paid_at: { gte: start, lt: end }, table: { is_counter: true, is_pickup: false } },
    _sum: { total: true },
    _count: true,
  });

  const [unbilledRow] = await tx.$queryRaw<{ v: Prisma.Decimal | null; tables: number }[]>`
    SELECT coalesce(sum(oi.line_total), 0) AS v, count(DISTINCT s.id)::int AS tables
    FROM orders o
    JOIN table_sessions s ON s.id = o.session_id AND s.shop_id = o.shop_id
    JOIN order_items oi ON oi.order_id = o.id AND oi.shop_id = o.shop_id
    WHERE o.shop_id = ${shop.id}::uuid AND o.status = 'served' AND s.status = 'open'
      AND o.completed_at >= ${start} AND o.completed_at < ${end}`;
  const unbilled = unbilledRow?.v ?? ZERO;

  const rec = await tx.dayReconciliation.findUnique({
    where: { shop_id_business_date: { shop_id: shop.id, business_date: new Date(`${date}T00:00:00Z`) } },
    include: { cash_by: { select: { name: true } }, bank_by: { select: { name: true } } },
  });

  const servedRevenue = billed.sub(credited).add(unbilled);
  const complete = rec?.cash_declared != null && rec?.bank_credited != null;
  const received = (rec?.cash_declared ?? ZERO).add(rec?.bank_credited ?? ZERO);
  const variance = complete ? received.sub(servedRevenue) : null;

  return {
    date,
    served_revenue: money(servedRevenue),
    billed: { bills, cash: money(byMethod.cash), online: money(byMethod.online), other: money(byMethod.other), total: money(billed), online_apps: onlineApps },
    counter_sales: { bills: counter._count, total: money(counter._sum.total) },
    credit_notes: money(credited),
    unbilled_served: { value: money(unbilled), tables: unbilledRow?.tables ?? 0 },
    expected: { cash: money(byMethod.cash.add(openCash)), bank: money(byMethod.online.add(byMethod.other).add(openBank)) },
    received: {
      cash_declared: rec?.cash_declared != null ? money(rec.cash_declared) : null,
      cash_declared_by: rec?.cash_by?.name ?? null,
      cash_declared_at: rec?.cash_declared_at?.toISOString() ?? null,
      bank_credited: rec?.bank_credited != null ? money(rec.bank_credited) : null,
      bank_entered_at: rec?.bank_entered_at?.toISOString() ?? null,
      total: money(received),
    },
    note: rec?.note ?? null,
    variance: variance ? money(variance) : null,
    status: !complete ? "incomplete" : variance!.isZero() ? "balanced" : variance!.isNegative() ? "short" : "over",
  };
}

export async function reconcileRoutes(app: FastifyInstance): Promise<void> {
  app.get("/owner/reconcile", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    const q = z.object({ date: DateStr.optional() }).safeParse(req.query);
    if (!q.success) throw badRequest("date must be YYYY-MM-DD");
    return withTenant(shop_id, async (tx) => {
      const shop = await tx.shop.findUniqueOrThrow({ where: { id: shop_id } });
      return reconcileDay(tx, shop, q.data.date ?? businessDate(new Date(), shop.business_day_cutoff));
    });
  });

  /** Owner types the bank-app credited figure (and may correct the cash figure, with a note). */
  app.put("/owner/reconcile/:date", { preHandler: requireOwner }, async (req) => {
    const { shop_id, user_id } = authOf(req);
    const date = DateStr.parse((req.params as { date?: string }).date);
    const body = OwnerEntryBody.parse(req.body);
    return withTenant(shop_id, async (tx) => {
      const shop = await tx.shop.findUniqueOrThrow({ where: { id: shop_id } });
      const now = new Date();
      const data: Prisma.DayReconciliationUncheckedUpdateInput = {};
      if (body.bank_credited !== undefined) Object.assign(data, { bank_credited: body.bank_credited, bank_entered_by: user_id, bank_entered_at: now });
      if (body.cash_declared !== undefined) Object.assign(data, { cash_declared: body.cash_declared, cash_declared_by: user_id, cash_declared_at: now });
      if (body.note !== undefined) data.note = body.note;
      const business_date = new Date(`${date}T00:00:00Z`);
      await tx.dayReconciliation.upsert({
        where: { shop_id_business_date: { shop_id, business_date } },
        update: data,
        create: { shop_id, business_date, ...(data as object) },
      });
      return reconcileDay(tx, shop, date);
    });
  });

  /**
   * Staff declare the counted cash for the current business day. BLIND: the response never contains
   * the expected figure, and a worker can declare only once per day (the owner can correct it).
   */
  app.post("/staff/cash-declaration", { preHandler: requireStaffEvenPaused }, async (req) => {
    const { shop_id, user_id, role } = authOf(req);
    const { amount } = CashDeclarationBody.parse(req.body);
    return withTenant(shop_id, async (tx) => {
      const shop = await tx.shop.findUniqueOrThrow({ where: { id: shop_id } });
      const date = businessDate(new Date(), shop.business_day_cutoff);
      const business_date = new Date(`${date}T00:00:00Z`);
      const existing = await tx.dayReconciliation.findUnique({ where: { shop_id_business_date: { shop_id, business_date } } });
      if (existing?.cash_declared != null && role !== "owner") {
        throw new AppError("ALREADY_DECLARED", 409, "Cash for today was already declared. Ask the owner to correct it.");
      }
      const now = new Date();
      await tx.dayReconciliation.upsert({
        where: { shop_id_business_date: { shop_id, business_date } },
        update: { cash_declared: amount, cash_declared_by: user_id, cash_declared_at: now },
        create: { shop_id, business_date, cash_declared: amount, cash_declared_by: user_id, cash_declared_at: now },
      });
      req.log.info({ business_date: date }, "cash declared");
      return { date, recorded: true };
    });
  });
}

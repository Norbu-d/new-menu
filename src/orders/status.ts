import type { FastifyInstance } from "fastify";
import { prisma } from "../db/client.js";
import { withTenant } from "../db/tenant.js";
import { notFound } from "../lib/errors.js";
import { errorPage, esc, newNonce, sendPage } from "../lib/html.js";
import { formatNu } from "../lib/money.js";
import { MENU_CSS, renderBill } from "../menu/render.js";
import { PublicIdParams } from "./schemas.js";
import { loadSessionView } from "./sessionView.js";

const STEPS = ["pending", "preparing", "served"] as const;
const STEP_LABEL = { pending: "Received", preparing: "Preparing", served: "Served" } as const;

/** The one pre-tenant read for this page: public_id -> shop_id via a SECURITY DEFINER function. */
async function shopIdForPublicId(publicId: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<{ shop_id: string | null }[]>`SELECT order_shop_by_public_id(${publicId}) AS shop_id`;
  return rows[0]?.shop_id ?? null;
}

async function loadStatus(publicId: string) {
  const shopId = await shopIdForPublicId(publicId);
  if (!shopId) return null;
  return withTenant(shopId, async (tx) => {
    const order = await tx.order.findUnique({ where: { public_id: publicId }, include: { table: true, session: true, shop: true } });
    if (!order) return null;
    const bill = await loadSessionView(tx, order.session_id, order.shop.prices_include_gst);
    return { order, bill };
  });
}

export async function statusRoutes(app: FastifyInstance): Promise<void> {
  /** Customer status page: this order's progress + the table's running total. Auto-refreshes. */
  app.get("/order/:publicId", async (req, reply) => {
    const p = PublicIdParams.safeParse(req.params);
    if (!p.success) return errorPage(reply, 404, "Order not found", "Check the link and try again.");
    const s = await loadStatus(p.data.publicId);
    if (!s) return errorPage(reply, 404, "Order not found", "Check the link and try again.");
    const { order, bill } = s;
    const shop = order.shop;

    const cancelled = order.status === "cancelled";
    const reached = STEPS.indexOf(order.status as (typeof STEPS)[number]);
    const steps = cancelled
      ? `<p class="cx">This order was cancelled. You will not be charged for it. Please ask the staff if this is unexpected.</p>`
      : `<ol class="steps">${STEPS.map((st, i) => `<li class="${i < reached ? "done" : i === reached ? "now" : ""}"${i === reached ? ' aria-current="step"' : ""}><span class="dot"></span>${STEP_LABEL[st]}</li>`).join("")}</ol>`;
    const sessionOpen = order.session.status === "open";
    const menuUrl = `/m/${encodeURIComponent(shop.slug)}/t/${encodeURIComponent(order.table.token)}`;

    const body = `<header class="top"><div class="in"><span class="wm">${esc(shop.name)}</span></div></header>
<main><section class="hero"><p class="kick">Table ${esc(order.table.label)}</p><h1 class="hl">Order <em>#${esc(order.short_code)}</em></h1><p class="hs">Say #${esc(order.short_code)} to the staff if you need to ask about it.</p></section>
<section class="card track">${steps}</section>
${renderBill(bill, shop, order.id)}
${sessionOpen ? `<a class="btn more" href="${esc(menuUrl)}">Order more</a><p class="fine c">This page updates by itself.</p>` : `<p class="fine c">This bill is closed${order.session.status === "paid" ? ` and paid: ${esc(formatNu(order.session.total))}` : ""}.</p>`}
</main>`;

    const nonce = newNonce();
    return sendPage(reply, {
      title: `Order #${order.short_code}`,
      css: `${MENU_CSS}.kick{position:relative;margin:0 0 6px;font-weight:700;font-size:.82rem;color:rgba(255,255,255,.7)}
.track{padding:20px 12px 16px}.steps{display:flex;list-style:none;padding:0;margin:0}.steps li{flex:1;text-align:center;font-size:.86rem;color:var(--muted);position:relative;padding-top:34px;font-weight:600}
.steps li::before{content:"";position:absolute;top:11px;left:-50%;width:100%;height:4px;border-radius:2px;background:var(--line);z-index:0}.steps li:first-child::before{display:none}
.steps .dot{position:absolute;top:2px;left:50%;transform:translateX(-50%);width:22px;height:22px;border-radius:50%;background:#fff;border:4px solid var(--line);z-index:1}
.steps .done,.steps .now{color:var(--ink)}.steps .done::before,.steps .now::before{background:var(--red)}.steps .done .dot{background:var(--red);border-color:var(--red)}
.steps .now .dot{border-color:var(--red);animation:ring 1.8s ease-out infinite}@keyframes ring{0%{box-shadow:0 0 0 0 rgba(229,37,42,.45)}100%{box-shadow:0 0 0 12px rgba(229,37,42,0)}}.cx{margin:0;font-weight:600;color:var(--muted)}
.more{display:block;margin:18px 0 0}.c{text-align:center}`,
      body,
      nonce,
      refreshSeconds: sessionOpen ? 15 : undefined,
    });
  });

  /** Same data as JSON, for polling clients and tests. */
  app.get("/order/:publicId/status.json", async (req) => {
    const p = PublicIdParams.safeParse(req.params);
    if (!p.success) throw notFound("Order");
    const s = await loadStatus(p.data.publicId);
    if (!s) throw notFound("Order");
    return {
      short_code: s.order.short_code,
      status: s.order.status,
      table: s.order.table.label,
      session_status: s.order.session.status,
      bill: {
        orders: s.bill.orders.map((o) => ({ short_code: o.short_code, status: o.status })),
        subtotal: s.bill.subtotal.toFixed(2),
        gst: s.bill.gst.toFixed(2),
        total: s.bill.total.toFixed(2),
      },
    };
  });
}

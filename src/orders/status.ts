import type { FastifyInstance } from "fastify";
import { prisma } from "../db/client.js";
import { withTenant } from "../db/tenant.js";
import { randomUUID } from "node:crypto";
import { publish } from "../events/bus.js";
import { AppError, forbidden, notFound } from "../lib/errors.js";
import { errorPage, esc, newNonce, sendPage } from "../lib/html.js";
import { formatNu } from "../lib/money.js";
import { isClosed } from "../menu/closed.js";
import { MENU_CSS, renderBill } from "../menu/render.js";
import { PublicIdParams } from "./schemas.js";
import { loadSessionView } from "./sessionView.js";
import { returnStock } from "./stock.js";
import { FOOD_CSS, foodCard, isHeld } from "./drinksFirst.js";
import { ringOnTablePage } from "../pickup/ring.js";

const STEPS = ["pending", "preparing", "served"] as const;
const STEP_LABEL = { pending: "Received", preparing: "Preparing", served: "Served" } as const;

/**
 * Keeps the page current without reloading it: every 15 s it fetches itself and swaps in the new <main>
 * only if something changed. If the connection drops, the page stays up, says so, and tries every 5 s.
 * The cancel button is handled on the document because <main> can be replaced under it.
 */
export const STATUS_SCRIPT = `(function(){
var main=document.querySelector('main'),last=main.innerHTML,timer,busy=false;
function net(off){var n=document.getElementById('net');if(n)n.hidden=!off}
function next(ms){clearTimeout(timer);timer=setTimeout(check,ms)}
function check(){if(busy)return;busy=true;var wait=15000,ctl=window.AbortController?new AbortController():null,cut=setTimeout(function(){if(ctl)ctl.abort()},12000);
 fetch(location.pathname,{cache:'no-store',signal:ctl?ctl.signal:undefined}).then(function(r){if(!r.ok)throw 0;return r.text()}).then(function(t){
  var m=new DOMParser().parseFromString(t,'text/html').querySelector('main');if(!m)throw 0;
  net(false);if(m.innerHTML!==last){last=m.innerHTML;main.innerHTML=last}
  if(!main.querySelector('.more'))wait=0}).catch(function(){net(true);wait=5000}).then(function(){clearTimeout(cut);busy=false;if(wait)next(wait)})}
window.addEventListener('online',check);
document.addEventListener('visibilitychange',function(){if(!document.hidden&&main.querySelector('.more'))check()});
document.addEventListener('click',function(ev){var b=ev.target.closest('#cx');if(!b)return;var e=document.getElementById('cxe');b.disabled=true;
 fetch(location.pathname+'/cancel',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(function(r){return r.json().then(function(j){
  if(r.ok)check();else{e.textContent=(j.error&&j.error.message)||'Could not cancel. Please ask the staff.';b.disabled=false}})})
 .catch(function(){e.textContent='No connection. Please ask the staff.';b.disabled=false})});
next(15000)})();`;

/** Styles of an order's progress page, shared with src/pickup/orderPage.ts. */
export const TRACK_CSS = `.kick{position:relative;margin:0 0 6px;font-weight:700;font-size:.82rem;color:rgba(255,255,255,.7)}
.track{padding:20px 12px 16px}.steps{display:flex;list-style:none;padding:0;margin:0}.steps li{flex:1;text-align:center;font-size:.86rem;color:var(--muted);position:relative;padding-top:34px;font-weight:600}
.steps li::before{content:"";position:absolute;top:11px;left:-50%;width:100%;height:4px;border-radius:2px;background:var(--line);z-index:0}.steps li:first-child::before{display:none}
.steps .dot{position:absolute;top:2px;left:50%;transform:translateX(-50%);width:22px;height:22px;border-radius:50%;background:#fff;border:4px solid var(--line);z-index:1}
.steps .done,.steps .now{color:var(--ink)}.steps .done::before,.steps .now::before{background:var(--red)}.steps .done .dot{background:var(--red);border-color:var(--red)}
.steps .now .dot{border-color:var(--red);animation:ring 1.8s ease-out infinite}@keyframes ring{0%{box-shadow:0 0 0 0 rgba(229,37,42,.45)}100%{box-shadow:0 0 0 12px rgba(229,37,42,0)}}.cx{margin:0;font-weight:600;color:var(--muted)}
.more{display:block;margin:18px 0 0}.undo{margin:16px 4px 0;border-top:1px solid var(--line);padding-top:12px}.undo summary{cursor:pointer;font-weight:700;color:var(--muted);font-size:.9rem}.undo p{margin:8px 0;font-size:.88rem;color:var(--muted)}.undo .btn{width:100%}.undo .err{color:var(--red-d);font-weight:600}.c{text-align:center}.net{position:fixed;left:16px;right:16px;bottom:16px;z-index:20;margin:0 auto;max-width:420px;padding:12px 16px;border-radius:14px;background:var(--ink);color:#fff;font-weight:600;font-size:.9rem;text-align:center}`;

/** The one pre-tenant read for this page: public_id -> shop_id via a SECURITY DEFINER function. */
export async function shopIdForPublicId(publicId: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<{ shop_id: string | null }[]>`SELECT order_shop_by_public_id(${publicId}) AS shop_id`;
  return rows[0]?.shop_id ?? null;
}

async function loadStatus(publicId: string) {
  const shopId = await shopIdForPublicId(publicId);
  if (!shopId) return null;
  return withTenant(shopId, async (tx) => {
    const order = await tx.order.findUnique({ where: { public_id: publicId }, include: { table: true, session: true, shop: true, items: true, food_order: { include: { items: true } } } });
    if (!order) return null;
    const bill = await loadSessionView(tx, order.session_id, order.shop.prices_include_gst);
    const ring = await ringOnTablePage(tx, order); // null unless this shop calls its tables too (D-33)
    return { order, bill, ring };
  });
}

export async function statusRoutes(app: FastifyInstance): Promise<void> {
  /** Customer status page: this order's progress + the table's running total. Auto-refreshes. */
  app.get("/order/:publicId", async (req, reply) => {
    const p = PublicIdParams.safeParse(req.params);
    if (!p.success) return errorPage(reply, 404, "Order not found", "Check the link and try again.");
    const s = await loadStatus(p.data.publicId);
    if (!s) return errorPage(reply, 404, "Order not found", "Check the link and try again.");
    const { order, bill, ring } = s;
    if (order.session.is_pickup) return reply.redirect(`/p/o/${order.public_id}`, 302);
    const shop = order.shop;

    const cancelled = order.status === "cancelled";
    const reached = STEPS.indexOf(order.status as (typeof STEPS)[number]);
    const steps = ring?.steps ? ring.steps : cancelled
      ? `<p class="cx">This order was cancelled. You will not be charged for it. Please ask the staff if this is unexpected.</p>`
      : `<ol class="steps">${STEPS.map((st, i) => `<li class="${i < reached ? "done" : i === reached ? "now" : ""}"${i === reached ? ' aria-current="step"' : ""}><span class="dot"></span>${STEP_LABEL[st]}</li>`).join("")}</ol>`;
    const sessionOpen = order.session.status === "open";
    // Drinks first (D-41): the food is its own order, shown here with the button that starts it.
    const held = isHeld(order);
    const food = order.food_order;
    const foodPart = !sessionOpen ? "" : held ? foodCard(order) : !food || food.status === "cancelled" ? "" : isHeld(food) ? foodCard(food)
      : `<a class="foodl" href="/order/${esc(food.public_id)}">Your food is order #${esc(food.short_code)}. See how it is going.</a>`;
    const also = food && ring && (food.status === "pending" || food.status === "preparing") ? `<i hidden data-also="/order/${esc(food.public_id)}"></i>` : ""; // so this phone rings for the food too (pickup/ring.ts)
    // Until the kitchen accepts, the guest can take the order back themselves (nothing cooked yet).
    const canCancel = sessionOpen && order.status === "pending";
    const menuUrl = `/m/${encodeURIComponent(shop.slug)}/t/${encodeURIComponent(order.table.token)}`;

    const body = `<header class="top"><div class="in"><span class="wm">${esc(shop.name)}</span></div></header>
<main><section class="hero"><p class="kick">Table ${esc(order.table.label)}</p><h1 class="hl">Order <em>#${esc(order.short_code)}</em></h1><p class="hs">Say #${esc(order.short_code)} to the staff if you need to ask about it.</p></section>
${foodPart}${also}${ring?.top ?? ""}<section class="card track">${held ? `<p class="cx">Not started yet. The kitchen waits for you.</p>` : steps}${canCancel ? `<details class="undo"><summary>Changed your mind?</summary><p>You can cancel until the kitchen accepts the order.</p><button type="button" class="btn ghost" id="cx">Yes, cancel order #${esc(order.short_code)}</button><p class="err" id="cxe" role="alert"></p></details>` : ""}</section>
${renderBill(bill, shop, order.id)}
${sessionOpen ? `${isClosed(shop) ? `<p class="more c">We are closed for new orders now.</p>` : `<a class="btn more" href="${esc(menuUrl)}">Order more</a>`}<p class="fine c">This page updates by itself.</p>` : `<p class="fine c">This bill is closed${order.session.status === "paid" ? ` and paid: ${esc(formatNu(order.session.total))}` : ""}.</p>`}
<p class="net" id="net" role="status" hidden>No connection. Still trying to update.</p></main>${sessionOpen ? `<script nonce="__NONCE__">${STATUS_SCRIPT}</script>` : ""}${ring?.script ?? ""}`;

    const nonce = newNonce();
    return sendPage(reply, {
      title: `Order #${order.short_code}`,
      css: `${ring?.css ?? ""}${MENU_CSS}${FOOD_CSS}${TRACK_CSS}`,
      body: body.replaceAll("__NONCE__", nonce),
      nonce,
      refreshSeconds: sessionOpen ? 15 : undefined,
      worker: !!ring,
    });
  });

  /** The guest takes back an order the kitchen has not accepted yet. Whoever holds the order link may. */
  app.post("/order/:publicId/cancel", async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && origin !== "null" && new URL(origin).host !== req.headers.host) throw forbidden("Cross-site request refused");
    const p = PublicIdParams.safeParse(req.params);
    if (!p.success) throw notFound("Order");
    const shopId = await shopIdForPublicId(p.data.publicId);
    if (!shopId) throw notFound("Order");
    const done = await withTenant(shopId, async (tx) => {
      const o = await tx.order.findUnique({ where: { public_id: p.data.publicId }, select: { id: true } });
      if (!o) throw notFound("Order");
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${o.id}::uuid FOR UPDATE`;
      const order = await tx.order.findUniqueOrThrow({ where: { id: o.id }, include: { session: { select: { status: true, is_pickup: true } } } });
      if (order.session.is_pickup) throw notFound("Order"); // it has its own page and cancel button
      if (order.status === "cancelled") return { order, replay: true };
      if (order.status !== "pending" || order.session.status !== "open") {
        throw new AppError("ALREADY_ACCEPTED", 409, "The kitchen has already started this order. Please ask the staff.");
      }
      const now = new Date();
      await tx.order.update({ where: { id: order.id }, data: { status: "cancelled", completed_at: now } });
      await returnStock(tx, await tx.orderItem.findMany({ where: { order_id: order.id } }));
      await tx.orderEvent.create({
        data: { id: randomUUID(), shop_id: shopId, order_id: order.id, from_status: "pending", to_status: "cancelled", reason: "Cancelled by the guest", created_at: now },
      });
      return { order, replay: false };
    });
    if (!done.replay) {
      publish(shopId, { type: "order.status", order_id: done.order.id, from: "pending", to: "cancelled" });
      publish(shopId, { type: "session.updated", session_id: done.order.session_id });
      req.log.info({ shop_id: shopId, order_id: done.order.id }, "order cancelled by guest");
    }
    return reply.send({ status: "cancelled" });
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
        orders: s.bill.orders.map((o) => ({ short_code: o.short_code, status: o.status, ...(isHeld(o) ? { waits: true } : {}) })),
        subtotal: s.bill.subtotal.toFixed(2),
        gst: s.bill.gst.toFixed(2),
        total: s.bill.total.toFixed(2),
      },
    };
  });
}

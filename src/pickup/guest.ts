import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Shop } from "@prisma/client";
import { computeBill } from "../billing/compute.js";
import { withTenant, type Tx } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { AppError, badRequest, forbidden, notFound } from "../lib/errors.js";
import { errorPage, esc, newNonce, sendPage } from "../lib/html.js";
import { formatNu } from "../lib/money.js";
import { limitView, RateLimiter } from "../lib/ratelimit.js";
import { brandingOf } from "../media/images.js";
import { closedPage, isClosed } from "../menu/closed.js";
import { ensureCustomerId, findShopBySlug, readCustomerId } from "../menu/context.js";
import { cartScript } from "../menu/cartScript.js";
import { bestSellers } from "../menu/public.js";
import { MENU_CSS, renderMenu } from "../menu/render.js";
import { shopIdForPublicId, STATUS_SCRIPT, TRACK_CSS } from "../orders/status.js";
import { returnStock } from "../orders/stock.js";
import { streamPings } from "./live.js";
import { menuPath } from "./owner.js";
import { pickupSettings, placePickup, voidIfEmpty } from "./orders.js";
import { RING_CSS, ringCard, ringScript, stepList, watchScript } from "./ring.js";
import { PickupOrderBody, PickupParams, PublicIdParams } from "./schemas.js";

// One QR code serves the whole shop, so the per-table order limit (lib/ratelimit.ts) would stop a rush.
const perPhone = new RateLimiter(8, 10 * 60_000);
const perShop = new RateLimiter(400, 10 * 60_000);
export const resetPickupLimits = () => [perPhone, perShop].forEach((l) => l.reset());

/** The shop behind /p/:slug/:token, if it takes pickup orders with this code. */
async function findPickup(params: unknown) {
  const p = PickupParams.safeParse(params);
  const shop = p.success ? await findShopBySlug(p.data.slug) : null;
  if (!p.success || !shop || shop.tier !== "full") return null;
  const settings = await withTenant(shop.id, (tx) => pickupSettings(tx, shop.id));
  return settings && settings.token === p.data.token ? { shop, settings } : null;
}

const ON_SEND = `var w=$('#who'),nm=w.value.trim().replace(/\\s+/g,' ');if(!nm){err.textContent='Type a name for your order first.';done();w.focus();return}body.name=nm;try{localStorage.setItem('pickup-name',nm)}catch(e){}`;
const ON_REFUSED = `var tk=x.j.error||{};if(tk.code==='NAME_TAKEN'){err.textContent=tk.message+' ';var ub=el('button','btn use','Use '+tk.suggestion);ub.type='button';ub.onclick=function(){$('#who').value=tk.suggestion;send()};err.appendChild(ub);done();return}
if(tk.issues&&tk.issues.some(function(i){return i.path==='name'})){err.textContent='Use up to 20 letters or numbers for the name.';done();return}`;
const PICKUP_SCRIPT = `${cartScript(ON_SEND, ON_REFUSED)}(function(){var w=document.getElementById('who');try{if(!w.value)w.value=localStorage.getItem('pickup-name')||''}catch(e){}})();`;
/** The link to a guest's own order, on the menu and on the closed page. */
const MINE_CSS = `.mine{display:flex;align-items:center;gap:12px;text-decoration:none;color:inherit}.mine b{font:italic 900 1.1rem var(--display)}.mine span{flex:1}.mine small{display:block;color:var(--muted)}.mine.ok{background:#166534;color:#fff}.mine.ok small{color:#fff}`;
const MENU_EXTRA_CSS = `.who{display:block;font-weight:700;font-size:.92rem;margin:4px 0 10px}.who input{width:100%;margin-top:6px;padding:13px 14px;border:2px solid var(--line);border-radius:12px;font:700 1.05rem var(--font);outline:none}.who input:focus{border-color:var(--red)}
#err .use{display:block;width:100%;margin-top:8px;background:var(--ink);box-shadow:none}${MINE_CSS}`;

const LABEL = (o: { status: string; call: unknown }) => (o.status === "pending" ? "Received" : o.call ? "Ready: pick it up at the counter" : "Being prepared");

async function loadOrder(tx: Tx, publicId: string) {
  return tx.order.findUnique({
    where: { public_id: publicId },
    include: { shop: true, session: true, pickup: true, call: true, items: { orderBy: { name_snapshot: "asc" } } },
  });
}

export async function pickupGuestRoutes(app: FastifyInstance): Promise<void> {
  /** What the pickup QR code opens: the shop's menu with a name box instead of a table. */
  app.get("/p/:slug/:token", async (req, reply) => {
    const found = await findPickup(req.params);
    if (!found) return errorPage(reply, 404, "Not found", "This QR code is no longer in use. Please ask at the counter.");
    const { shop, settings } = found;
    if (!settings.enabled) return errorPage(reply, 503, shop.name, "Pickup ordering is off right now. Please order at the counter. An order you already sent is still being made.");
    if (shop.status === "suspended") return errorPage(reply, 503, shop.name, "Online ordering is not available right now. Please order at the counter.");
    const customerId = ensureCustomerId(req, reply);
    limitView({ deviceId: customerId, ip: req.ip });

    const data = await withTenant(shop.id, async (tx) => ({
      items: await tx.menuItem.findMany({ where: { deleted_at: null }, orderBy: [{ sort_order: "asc" }, { name: "asc" }] }),
      branding: await brandingOf(tx, shop.slug),
      best: await bestSellers(tx, shop.id),
      mine: await tx.pickupOrder.findMany({
        where: { customer_id: customerId, order: { status: { in: ["pending", "preparing"] } } },
        include: { order: { select: { public_id: true, short_code: true, status: true, call: true } } },
      }),
    }));
    const mine = data.mine
      .map(({ name, order: o }) => `<a class="card mine${o.call ? " ok" : ""}" href="/p/o/${esc(o.public_id)}"><span><b>${esc(name)} #${esc(o.short_code)}</b><small>${LABEL(o)}</small></span>Open</a>`)
      .join("");
    if (isClosed(shop)) return closedPage(reply, { shop, href: req.url, mine, css: MINE_CSS });
    const nonce = newNonce();
    const page = renderMenu({
      shop, table: { label: "" }, items: data.items, best: data.best, bill: null, branding: data.branding, nonce,
      pickup: {
        title: `${shop.name}, pickup`,
        heading: `Order &amp; <em>pick up</em>`,
        sub: settings.pay_first ? "Choose, pay at the counter, and we call you when it's ready." : "Choose, send, and we call you when it's ready. Pay at the counter.",
        top: mine,
        form: `<label class="who">Name for this order<input id="who" maxlength="20" autocomplete="given-name" autocapitalize="words" placeholder="e.g. Dorji"></label><p class="fine">We call this name and show it on the counter screen. ${settings.pay_first ? "Pay at the counter first, then the kitchen starts." : "You pay at the counter."}${shop.service_charge_rate.isZero() ? "" : " Service charge is added at the counter."}</p>`,
        script: PICKUP_SCRIPT,
      },
    });
    return sendPage(reply, { ...page, css: page.css + MENU_EXTRA_CSS, body: page.body + watchScript(nonce), nonce });
  });

  app.post("/p/:slug/:token/orders", async (req, reply) => {
    const found = await findPickup(req.params);
    if (!found) throw notFound("Pickup");
    const { shop, settings } = found;
    if (shop.status === "suspended") throw new AppError("SHOP_SUSPENDED", 403, "This restaurant is not taking orders right now.");
    if (!settings.enabled) throw new AppError("PICKUP_OFF", 403, "Pickup ordering is off right now. Please order at the counter.");
    const body = PickupOrderBody.parse(req.body);
    const customerId = readCustomerId(req);
    if (!customerId) throw badRequest("Please reload the menu and try again.");
    const out = await placePickup(shop, settings.pay_first, customerId, body);
    if (out.kind === "taken") {
      const message = out.mine ? `You already have an order named ${body.name}.` : `The name ${body.name} is taken right now.`;
      return reply.status(409).send({ error: { code: "NAME_TAKEN", message, suggestion: out.suggestion } });
    }
    req.log.info({ shop_id: shop.id, order_id: out.order_id, created: out.created }, "pickup order");
    return reply.status(out.created ? 201 : 200).send({ public_id: out.public_id, short_code: out.short_code, items: out.items, status_url: `/p/o/${out.public_id}` });
  });

  /** The guest's own order: its progress, the ring, and what it costs. */
  app.get("/p/o/:publicId", async (req, reply) => {
    const missing = () => errorPage(reply, 404, "Order not found", "Check the link and try again.");
    const p = PublicIdParams.safeParse(req.params);
    const shopId = p.success ? await shopIdForPublicId(p.data.publicId) : null;
    if (!p.success || !shopId) return missing();
    const found = await withTenant(shopId, async (tx) => ({ o: await loadOrder(tx, p.data.publicId), settings: await pickupSettings(tx, shopId) }));
    const o = found.o;
    if (!o?.pickup) return missing();
    return sendPage(reply, orderPage(o.shop, { ...o, pickup: o.pickup }, found.settings?.enabled && !isClosed(o.shop) ? menuPath(o.shop, found.settings) : null));
  });

  app.get("/p/o/:publicId/live", async (req, reply) => pingOrder(req, reply));
  /** The same pings for a table order's page, where the shop calls its tables. */
  app.get("/order/:publicId/live", async (req, reply) => pingOrder(req, reply));
  const pingOrder = async (req: Parameters<typeof streamPings>[0], reply: Parameters<typeof streamPings>[1]) => {
    const { publicId } = PublicIdParams.parse(req.params);
    const shopId = await shopIdForPublicId(publicId);
    const id = shopId && (await withTenant(shopId, async (tx) => ((await pickupSettings(tx, shopId)) ? tx.order.findUnique({ where: { public_id: publicId }, select: { id: true } }) : null)))?.id;
    if (!shopId || !id) throw notFound("Order");
    streamPings(req, reply, shopId, (e) => "order_id" in e && e.order_id === id);
  };

  /** The guest takes back an order nobody has started or taken money for. */
  app.post("/p/o/:publicId/cancel", async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && origin !== "null" && new URL(origin).host !== req.headers.host) throw forbidden("Cross-site request refused");
    const { publicId } = PublicIdParams.parse(req.params);
    const shopId = await shopIdForPublicId(publicId);
    if (!shopId) throw notFound("Order");
    const id = await withTenant(shopId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE public_id = ${publicId} FOR UPDATE`;
      const o = await loadOrder(tx, publicId);
      if (!o?.pickup) throw notFound("Order");
      if (o.status === "cancelled") return null;
      if (o.status !== "pending" || o.session.status !== "open") throw new AppError("ALREADY_ACCEPTED", 409, "This order has already been started or paid. Please ask at the counter.");
      const now = new Date();
      await tx.order.update({ where: { id: o.id }, data: { status: "cancelled", completed_at: now } });
      await returnStock(tx, o.items);
      await tx.orderEvent.create({ data: { id: randomUUID(), shop_id: shopId, order_id: o.id, from_status: "pending", to_status: "cancelled", reason: "Cancelled by the guest", created_at: now } });
      await voidIfEmpty(tx, o.session_id, null);
      return o.id;
    });
    if (id) publish(shopId, { type: "order.status", order_id: id, from: "pending", to: "cancelled" });
    return reply.send({ status: "cancelled" });
  });

  app.addHook("preHandler", async (req) => {
    if (req.method !== "POST" || !req.routeOptions.url?.endsWith("/orders")) return;
    const id = readCustomerId(req);
    if (id && (!perPhone.hit(id) || !perShop.hit((req.params as { slug: string }).slug))) throw new AppError("RATE_LIMITED", 429, "Too many orders. Please wait a moment and try again.");
  });
}

type Loaded = NonNullable<Awaited<ReturnType<typeof loadOrder>>>;
function orderPage(shop: Shop, o: Omit<Loaded, "pickup"> & { pickup: NonNullable<Loaded["pickup"]> }, menuUrl: string | null) {
  const code = esc(o.short_code);
  const name = o.pickup.name;
  const paid = o.session.status === "paid";
  const waitPay = o.status === "pending" && o.pickup.pay_first && !paid;
  const live = o.status === "pending" || o.status === "preparing";
  const total = paid ? o.session.total : computeBill(o.items, shop).total;
  const listed = o.items.reduce((a, i) => a.add(i.price_snapshot.mul(i.qty)), total.mul(0));
  const extra = total.sub(listed);
  const lines = o.items
    .map((i) => `<div class="bl${i.qty ? "" : " rm"}"><span><b class="bq">${i.qty || i.removed_qty}&times;</b> ${esc(i.name_snapshot)}${i.note ? ` <span class="muted">${esc(i.note)}</span>` : ""}${i.removed_qty ? ` <span class="muted">(${i.qty ? `${i.removed_qty} ` : ""}removed)</span>` : ""}</span><span class="num">${esc(formatNu(i.price_snapshot.mul(i.qty)))}</span></div>`)
    .join("");
  const steps =
    o.status === "cancelled"
      ? `<p class="cx">This order was cancelled. Please ask at the counter if this is unexpected.</p>`
      : o.status === "served"
        ? `<p class="cx">Collected. Enjoy your food, and kadrinchey la!</p>`
        : stepList([o.pickup.pay_first ? (paid ? "Paid" : "Payment") : "Received", "Preparing", "Ready"], o.call ? 2 : o.status === "preparing" ? 1 : 0);
  const pay = waitPay
    ? `<section class="card pf"><b>Pay ${esc(formatNu(total))} at the counter</b><p>Say ${esc(name)} or #${code}. The kitchen starts as soon as you have paid.</p></section>`
    : "";
  const undo = o.status === "pending" && !paid
    ? `<details class="undo"><summary>Changed your mind?</summary><p>You can cancel until the kitchen starts.</p><button type="button" class="btn ghost" id="cx">Yes, cancel order #${code}</button><p class="err" id="cxe" role="alert"></p></details>`
    : "";
  const menu = menuUrl ? `<a class="btn${live ? " more" : " again"}" href="${esc(menuUrl)}">${live ? "Order something else" : "Order again"}</a>` : live ? `<span class="more"></span>` : "";
  const nonce = newNonce();
  const body = `<header class="top"><div class="in"><span class="wm">${esc(shop.name)}</span></div></header>
<main><section class="hero"><p class="kick">Pickup order #${code}</p><h1 class="hl"><em>${esc(name)}</em></h1><p class="hs">${o.call && live ? "Your order is ready." : live ? "We call this name when it's ready." : "Thank you for ordering."}</p></section>
${pay}${live ? ringCard({ calls: o.call?.calls ?? 0, who: name, code: o.short_code, until: paid ? "collected" : "paid" }) : ""}<section class="card track">${steps}${undo}</section>
<section class="card"><b>What you ordered</b>${lines}<div class="tot">${extra.isZero() ? "" : `<div class="tr muted"><span>Service charge, tax and rounding</span><span class="num">${esc(formatNu(extra))}</span></div>`}<div class="tr big"><span>${paid ? "Paid" : o.status === "cancelled" ? "Not charged" : "To pay at the counter"}</span><span class="num">${esc(formatNu(o.status === "cancelled" && !paid ? total.mul(0) : total))}</span></div></div></section>
${menu}<p class="net" id="net" role="status" hidden>No connection. Still trying to update.</p></main>${live ? `<script nonce="${nonce}">${STATUS_SCRIPT}</script>${ringScript.replace("__NONCE__", nonce)}` : ""}`;
  return {
    title: `${name} #${o.short_code}`,
    nonce,
    css: `${MENU_CSS}${TRACK_CSS}${RING_CSS}.pf{background:#FFF3E3;border-color:#FAD9B0;color:#7C2D12}.pf b{font:800 1.15rem var(--display)}.pf p{margin:4px 0 0}.again{display:block;margin:18px 0 0}`,
    body,
    refreshSeconds: live ? 15 : undefined,
    worker: live,
  };
}

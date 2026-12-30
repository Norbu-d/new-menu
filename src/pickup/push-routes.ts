import { readFileSync } from "node:fs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { withTenant } from "../db/tenant.js";
import { AppError, badRequest, forbidden, notFound } from "../lib/errors.js";
import { shopIdForPublicId } from "../orders/status.js";
import { pickupSettings } from "./orders.js";
import { encrypt, isPushService, type Phone } from "./push.js";
import { PublicIdParams } from "./schemas.js";

const bytes = (n: number) => z.string().max(120).regex(/^[\w-]+=*$/).refine((s) => Buffer.from(s, "base64url").length === n);
const Body = z.object({ endpoint: z.string().max(1000).refine(isPushService), keys: z.object({ p256dh: bytes(65), auth: bytes(16) }) });

const HALF_DAY = 12 * 3600_000;

async function savePhone(req: FastifyRequest) {
  const origin = req.headers.origin;
  if (origin && origin !== "null" && new URL(origin).host !== req.headers.host) throw forbidden("Cross-site request refused");
  const { publicId } = PublicIdParams.parse(req.params);
  const body = Body.safeParse(req.body);
  if (!body.success) throw badRequest("This browser cannot get notifications from us.");
  const phone: Phone = { endpoint: body.data.endpoint, ...body.data.keys };
  try {
    encrypt("", phone); // a key that is not a real one fails here, not when the food is ready
  } catch {
    throw badRequest("This browser cannot get notifications from us.");
  }
  const shopId = await shopIdForPublicId(publicId);
  if (!shopId) throw notFound("Order");
  await withTenant(shopId, async (tx) => {
    // Locked, so an order that finishes at this moment is not remembered after it was forgotten.
    await tx.$queryRaw`SELECT id FROM orders WHERE public_id = ${publicId} FOR UPDATE`;
    const o = await tx.order.findUnique({ where: { public_id: publicId }, include: { session: { select: { is_pickup: true } } } });
    if (!o || (!o.session.is_pickup && !(await pickupSettings(tx, shopId))?.ring_tables)) throw notFound("Order");
    if (o.status !== "pending" && o.status !== "preparing") throw new AppError("STALE", 409, "This order is already finished.");
    await tx.orderPush.deleteMany({ where: { created_at: { lt: new Date(Date.now() - HALF_DAY) } } }); // orders nobody ever finished
    await tx.orderPush.upsert({ where: { order_id: o.id }, create: { order_id: o.id, shop_id: shopId, ...phone }, update: phone });
  });
  return { ok: true };
}

/** Shows the notification, unless the order's page is on screen and ringing already. A tap opens that page. */
const WORKER = `self.addEventListener('install',function(){self.skipWaiting()});
function pages(){return self.clients.matchAll({type:'window',includeUncontrolled:true})}
function path(c){return new URL(c.url).pathname}
self.addEventListener('push',function(e){var u='',s='';try{var d=e.data.json();u=d.u;s=d.s}catch(x){}if(!/^\\/(p\\/o|order)\\/[\\w-]+$/.test(u))return;
 e.waitUntil(pages().then(function(cs){if(cs.some(function(c){return c.visibilityState==='visible'&&path(c)===u}))return;
  return self.registration.showNotification(s?s+': your order is ready':'Your order is ready',{body:'Come and pick it up at the counter. Tap to open your order.',tag:u,renotify:true,requireInteraction:true,vibrate:[400,150,400,150,600],icon:'/ring/icon.png',badge:'/ring/badge.png',data:u})}))});
self.addEventListener('notificationclick',function(e){var u=e.notification.data;e.notification.close();
 e.waitUntil(pages().then(function(cs){var c=cs.filter(function(c){return path(c)===u})[0];return c?c.focus():self.clients.openWindow(u)}))});`;

export async function pushRoutes(app: FastifyInstance): Promise<void> {
  app.post("/p/o/:publicId/notify", savePhone);
  app.post("/order/:publicId/notify", savePhone);
  app.get("/ring-sw.js", async (_req, reply) =>
    reply.header("content-type", "text/javascript; charset=utf-8").header("cache-control", "no-cache").header("x-content-type-options", "nosniff").send(WORKER),
  );
  for (const f of ["icon.png", "badge.png"]) {
    const png = readFileSync(new URL(`../../public/ring/${f}`, import.meta.url));
    app.get(`/ring/${f}`, async (_req, reply) => reply.header("content-type", "image/png").header("cache-control", "public, max-age=604800").header("x-content-type-options", "nosniff").send(png));
  }
}

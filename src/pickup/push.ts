import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { config } from "../config.js";
import { withTenant } from "../db/tenant.js";
import { AppError, badRequest, forbidden, notFound } from "../lib/errors.js";
import { shopIdForPublicId } from "../orders/status.js";
import { pickupSettings } from "./orders.js";
import { PublicIdParams } from "./schemas.js";

/**
 * "Your order is ready" as a real phone notification, for guests who said yes on their order page (D-35).
 * It reaches a phone that is in another app, where the page itself may be paused. Standard web push: the
 * phone's browser gives an address at its maker's push service, and only that phone can read the message
 * (RFC 8291). Our key (RFC 8292) is made from JWT_SECRET, so there is nothing extra to set up; if that
 * secret changes, a phone simply signs up again on its next order.
 */
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");

const vapid = (() => {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(hkdfSync("sha256", config.JWT_SECRET, "", "menu web push key v1", 32)));
  const pub = ecdh.getPublicKey();
  // Left padded: a private number with a leading zero byte comes back shorter.
  const d = Buffer.concat([Buffer.alloc(32), ecdh.getPrivateKey()]).subarray(-32);
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)), d: b64(d) } });
  return { key, pub: b64(pub) };
})();

/** We post to this address, so only the push services of real browsers are accepted, never any other host. */
const SERVICES = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*(push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com))$/;
export function isPushService(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.port && !u.username && !u.password && SERVICES.test(u.hostname);
  } catch {
    return false;
  }
}
const bytes = (n: number) => z.string().max(120).regex(/^[\w-]+=*$/).refine((s) => Buffer.from(s, "base64url").length === n);
const Body = z.object({ endpoint: z.string().max(1000).refine(isPushService), keys: z.object({ p256dh: bytes(65), auth: bytes(16) }) });

type Phone = { endpoint: string; p256dh: string; auth: string };

/** RFC 8291: encrypted so that only this phone can read it. */
export function encrypt(text: string, phone: Pick<Phone, "p256dh" | "auth">): Buffer {
  const theirs = Buffer.from(phone.p256dh, "base64url");
  const once = createECDH("prime256v1");
  const ours = once.generateKeys();
  const info = (s: string) => Buffer.from(`${s}\0`);
  const ikm = Buffer.from(hkdfSync("sha256", once.computeSecret(theirs), Buffer.from(phone.auth, "base64url"), Buffer.concat([info("WebPush: info"), theirs, ours]), 32));
  const salt = randomBytes(16);
  const part = (name: string, n: number) => Buffer.from(hkdfSync("sha256", ikm, salt, info(name), n));
  const c = createCipheriv("aes-128-gcm", part("Content-Encoding: aes128gcm", 16), part("Content-Encoding: nonce", 12));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([ours.length]), ours, c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
}

/** Proves to the push service that the message comes from the site the guest allowed. */
function authorization(endpoint: string): string {
  const part = (o: object) => b64(Buffer.from(JSON.stringify(o)));
  const body = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 3600, sub: config.PUBLIC_BASE_URL })}`;
  return `vapid t=${body}.${b64(sign("sha256", Buffer.from(body), { key: vapid.key, dsaEncoding: "ieee-p1363" }))}, k=${vapid.pub}`;
}

/** The status code. 15 minutes: a phone that was off for longer must not ring for food long gone. */
async function send(phone: Phone, payload: object): Promise<number> {
  const res = await fetch(phone.endpoint, {
    method: "POST",
    headers: { authorization: authorization(phone.endpoint), "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "900", urgency: "high" },
    body: new Uint8Array(encrypt(JSON.stringify(payload), phone)),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  await res.body?.cancel();
  return res.status;
}

/** After Ready or Call again is saved. Staff never wait for it, and a failure never undoes their tap. */
export async function notifyReady(shopId: string, orderId: string, log: FastifyBaseLogger): Promise<void> {
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      // Read again before the second try: the order may be finished by then, and its phone forgotten.
      const row = await withTenant(shopId, (tx) => tx.orderPush.findUnique({ where: { order_id: orderId }, include: { order: { select: { public_id: true, session: { select: { is_pickup: true } } } } } }));
      if (!row) return;
      const status = await send(row, { u: `${row.order.session.is_pickup ? "/p/o/" : "/order/"}${row.order.public_id}` }).catch(() => 0);
      if (status >= 200 && status < 300) return log.info({ shop_id: shopId, order_id: orderId, attempt }, "ready notification sent");
      log.warn({ shop_id: shopId, order_id: orderId, status, attempt }, "ready notification not accepted");
      if (status === 404 || status === 410) {
        await withTenant(shopId, (tx) => tx.orderPush.deleteMany({ where: { order_id: orderId, endpoint: row.endpoint } }));
        return;
      }
      if (status >= 400 && status < 500 && status !== 429) return;
      if (attempt === 1) await new Promise((r) => setTimeout(r, 2000));
    }
  } catch (err) {
    log.error({ err, shop_id: shopId, order_id: orderId }, "ready notification failed");
  }
}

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
self.addEventListener('push',function(e){var u='';try{u=e.data.json().u}catch(x){}if(!/^\\/(p\\/o|order)\\/[\\w-]+$/.test(u))return;
 e.waitUntil(pages().then(function(cs){if(cs.some(function(c){return c.visibilityState==='visible'&&path(c)===u}))return;
  return self.registration.showNotification('Your order is ready',{body:'Come and pick it up at the counter.',tag:u,renotify:true,requireInteraction:true,vibrate:[400,150,400,150,600],icon:'/ring/icon.png',badge:'/ring/badge.png',data:u})}))});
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

/** On the order page while it waits. Hidden until the script knows what this phone can do. */
export const PUSH_CARD = `<section class="card rg" id="nt" hidden><p><b id="nt-h"></b><span id="nt-t"></span></p><div class="rb"><button type="button" class="btn" id="nt-y">Yes, notify me</button><button type="button" class="btn ghost" id="nt-n">No thanks</button></div></section>`;

/**
 * Asks once per order, and only after a tap on our own button does the phone ask too: Chrome hides
 * questions that pop up by themselves. iPhones allow this only for a site on the Home Screen, so there we
 * only say what works. A phone that already said yes is signed up without asking again.
 */
export const PUSH_SCRIPT = `(function(){var main=document.querySelector('main'),me=location.pathname,K='nt-no:'+me,
ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1),
can=!ios&&window.isSecureContext&&'serviceWorker'in navigator&&'PushManager'in window&&'Notification'in window,st=can&&Notification.permission==='default'?'ask':'';
function $(i){return document.getElementById(i)}
try{if(st&&sessionStorage.getItem(K))st=''}catch(e){}
function ui(){var c=$('nt');if(!c)return;var m={ask:['Get a notification when it is ready?','Then you can use other apps while you wait.'],
 wait:['Tap Allow','Your phone asks if we may send notifications.'],on:['We will notify you','You can use other apps. Keep your sound on.'],
 no:['No notification','That is fine. Keep this page open to hear the ring.'],bad:['Notifications do not work here','Keep this page open to hear the ring.']}[st]||(ios?['Keep this page open','An iPhone rings only while this page is on the screen.']:null);
 c.hidden=!m;if(!m)return;[['nt-h',m[0]],['nt-t',m[1]]].forEach(function(a){if($(a[0]).textContent!==a[1])$(a[0]).textContent=a[1]});$('nt-y').parentNode.hidden=st!=='ask'}
function set(s){st=s;ui()}
function key(s){return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),function(c){return c.charCodeAt(0)})}
function active(r){return new Promise(function(ok,no){var w=r.installing||r.waiting;if(r.active||!w)return ok(r);w.addEventListener('statechange',function(){if(w.state==='activated')ok(r);else if(w.state==='redundant')no()})})}
function join(){return navigator.serviceWorker.register('/ring-sw.js',{scope:'/ring/'}).then(active).then(function(r){var o={userVisibleOnly:true,applicationServerKey:key('${vapid.pub}')};
  return r.pushManager.subscribe(o).catch(function(){return r.pushManager.getSubscription().then(function(s){if(!s)throw 0;return s.unsubscribe()}).then(function(){return r.pushManager.subscribe(o)})})})
 .then(function(s){return fetch(me+'/notify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(s)})}).then(function(r){if(!r.ok)throw 0;set('on')}).catch(function(){set('bad')})}
document.addEventListener('click',function(e){if(e.target.closest('#nt-n')){try{sessionStorage.setItem(K,'1')}catch(x){}set('no')}
 else if(e.target.closest('#nt-y')){set('wait');Notification.requestPermission().then(function(p){if(p==='granted')return join();set('no')},function(){set('bad')})}});
/* Back on this page, or the order is finished: the notification has done its work. */
function clear(){if(!can||document.hidden)return;navigator.serviceWorker.getRegistration('/ring/').then(function(r){return r&&r.getNotifications({tag:me})}).then(function(l){(l||[]).forEach(function(n){n.close()})}).catch(function(){})}
document.addEventListener('visibilitychange',clear);new MutationObserver(function(){ui();clear()}).observe(main,{childList:true});
if(can&&$('nt')&&Notification.permission==='granted')join();ui();clear()})();`;

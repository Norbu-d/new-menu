import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import { config } from "../config.js";
import { withTenant } from "../db/tenant.js";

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
export type Phone = { endpoint: string; p256dh: string; auth: string };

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

/** Whom a push service may contact about these messages: our site. It must be https, also on a test computer. */
const CONTACT = config.PUBLIC_BASE_URL.startsWith("https:") ? config.PUBLIC_BASE_URL : "https://localhost";

/** Proves to the push service that the message comes from the site the guest allowed. */
function authorization(endpoint: string): string {
  const part = (o: object) => b64(Buffer.from(JSON.stringify(o)));
  const body = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 3600, sub: CONTACT })}`;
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
      const row = await withTenant(shopId, (tx) => tx.orderPush.findUnique({ where: { order_id: orderId }, include: { order: { select: { public_id: true, shop: { select: { name: true } }, session: { select: { is_pickup: true } } } } } }));
      if (!row) return;
      const status = await send(row, { u: `${row.order.session.is_pickup ? "/p/o/" : "/order/"}${row.order.public_id}`, s: row.order.shop.name }).catch(() => 0);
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

/** On the order page while it waits. Hidden until the script knows what this phone can do. */
export const PUSH_CARD = `<section class="card rg" id="nt" hidden><p><b id="nt-h"></b><span id="nt-t"></span></p><div class="rb"><button type="button" class="btn" id="nt-y">Yes, notify me</button><button type="button" class="btn ghost" id="nt-n">No thanks</button></div></section>`;

/**
 * The question over the whole page. Chrome on Android (155 and later) asks with only a small white bar under
 * the web address, which goes away by itself; on our white page guests did not see it. So the page turns
 * dark while it shows, with an arrow to it, and nothing of ours in the top 120 px where the bar lies.
 */
export const PUSH_CSS = `#ask{position:fixed;inset:0;z-index:50;overflow:auto;display:flex;flex-direction:column;align-items:center;gap:16px;padding:120px 24px 32px;text-align:center;color:#fff;background:#141417}
#ask .big{width:96px;height:96px;flex:none;border-radius:50%;background:#fff;color:#C41C21;display:grid;place-items:center}#ask .big svg{width:52px;height:52px}#ask .up{display:none;align-self:flex-end;width:84px;height:96px;margin-right:4px;color:#FACC15;animation:up 1s ease-in-out infinite}
#ask.at .big{display:none}#ask.at .up{display:block}#ask b{font:800 clamp(1.7rem,8vw,2.3rem)/1.15 var(--display)}#ask p{margin:0;font-size:1.15rem;line-height:1.45;max-width:21em;white-space:pre-line}#ask .btn{width:100%;max-width:340px;padding:18px 20px;font-size:1.2rem}#ask .later{border:0;background:none;color:#fff;font:600 1rem var(--font);text-decoration:underline;padding:12px 20px;cursor:pointer}
@keyframes up{0%,100%{transform:translateY(0)}50%{transform:translateY(-14px)}}@media (prefers-reduced-motion:reduce){#ask .up{animation:none}}`;

/**
 * Asks once per order, and only after a tap on our own button does the phone ask too: Chrome hides
 * questions that pop up by themselves. The ring button counts as that tap too, because guests overlooked a
 * second question. iPhones allow this only for a site on the Home Screen: there the same question works,
 * and in an ordinary iPhone tab we say how to get it. A phone that already said yes is not asked again.
 */
export const PUSH_SCRIPT = `(function(){var main=document.querySelector('main'),me=location.pathname,K='nt-no:'+me,
ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1),
can=window.isSecureContext&&'serviceWorker'in navigator&&'PushManager'in window&&'Notification'in window,st=can?{'default':'ask',denied:'off'}[Notification.permission]||'':'';
function $(i){return document.getElementById(i)}
try{if(st==='ask'&&sessionStorage.getItem(K))st=''}catch(e){}
function ui(){var c=$('nt');if(!c)return;var m={ask:['Get a notification when it is ready?','It shows the restaurant name, also while you use other apps.'],
 wait:['Tap Allow','Your phone asks if we may send notifications.'],join:['One moment','Setting up your notification. Stay on this page until it is done.'],on:['We will notify you','You can use other apps. Keep your sound on.'],
 missed:['Get a notification when it is ready?','Tap Yes, then tap Allow at the top of your screen.'],
 off:['Notifications are off','Your phone blocks them for this site. To allow them, tap the sign left of the web address, then Permissions, then turn on Notifications. Or keep this page open to hear the ring.'],
 no:['No notification','That is fine. Keep this page open to hear the ring.'],bad:['Notifications do not work here','Keep this page open to hear the ring.']}[st]||(can?null:ios?['Keep this page on your screen','An iPhone cannot ring from here while you use another app. For a notification: tap Share, then Add to Home Screen, and open your order from the new icon.']:/Android/.test(navigator.userAgent)?['Keep this page open','To get a notification when it is ready, open this page in Chrome.']:null);
 c.hidden=!m;if(!m)return;[['nt-h',m[0]],['nt-t',m[1]]].forEach(function(a){if($(a[0]).textContent!==a[1])$(a[0]).textContent=a[1]});$('nt-y').parentNode.hidden=st!=='ask'&&st!=='missed'}
/* The big question. Open from the start until the guest answers; 'open' stays false once they closed it. */
var open=st==='ask',late=0,WAY='Tap the sign left of the web address, then Permissions. Next to Notifications, tap Subscribe or switch it on.';
function big(){var a=$('ask'),m=!open||!$('nt')?null:{ask:['Know when your food is ready','Your phone shows a notification from the restaurant, even while you use other apps.','Turn on notifications','No thanks'],
 wait:ios?['Tap Allow','Your phone is asking now.','','Close']:['Tap \u201CAllow\u201D at the top',"Your phone asks \u201CGet notifications?\u201D under the web address. Tap Allow there.",'','Close'],
 missed:['You did not tap Allow yet','The question closes by itself after a short time. Show it again, then tap Allow at the top.'+(late>1&&!ios?'\\n\\nCannot see it? '+WAY:''),'Show it again','No thanks'],
 off:['Notifications are blocked',ios?'Open Settings, then Notifications, choose this app and allow them.':WAY,'','Continue without'],
 join:['One moment','Stay on this page until it is done.','','Close'],on:['All set','We will notify you when your food is ready. You can use other apps now.','OK','']}[st];
 if(!m){if(a)a.remove();document.body.style.overflow='';return}
 if(!a){a=document.createElement('div');a.id='ask';a.setAttribute('role','dialog');a.setAttribute('aria-modal','true');a.setAttribute('aria-labelledby','ask-h');
  a.innerHTML='<svg class="up" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21V3M4 11l8-8 8 8"/></svg><div class="big"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2.2 2.2 0 0 0 4 0"/></svg></div><b id="ask-h" aria-live="assertive"></b><p></p><button type="button" class="btn" id="ask-y"></button><button type="button" class="later" id="ask-n"></button>';
  document.body.appendChild(a);document.body.style.overflow='hidden'}
 a.className=st==='wait'&&!ios?'at':'';[a.querySelector('b'),a.querySelector('p'),$('ask-y'),$('ask-n')].forEach(function(e,i){if(e.textContent!==m[i])e.textContent=m[i];e.hidden=!m[i]})}
function set(s){st=s;ui();big()}
function key(s){return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),function(c){return c.charCodeAt(0)})}
function active(r){return new Promise(function(ok,no){var w=r.installing||r.waiting;if(r.active||!w)return ok(r);w.addEventListener('statechange',function(){if(w.state==='activated')ok(r);else if(w.state==='redundant')no()})})}
function join(){set('join');return navigator.serviceWorker.register('/ring-sw.js',{scope:'/ring/'}).then(active).then(function(r){var o={userVisibleOnly:true,applicationServerKey:key('${vapid.pub}')};
  return r.pushManager.subscribe(o).catch(function(){return r.pushManager.getSubscription().then(function(s){if(!s)throw 0;return s.unsubscribe()}).then(function(){return r.pushManager.subscribe(o)})})})
 .then(function(s){return fetch(me+'/notify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(s)})}).then(function(r){if(!r.ok)throw 0;set('on')}).catch(function(){set('bad')})}
/* The answer comes from the question, or later from the phone's settings: whichever is first signs up. */
function answer(p){if(st==='join'||st==='on'||!$('nt'))return;if(p==='granted')return join();if(p==='denied')return set('off');if(st==='wait'){late++;set('missed')}}
function ask(){open=true;set('wait');Notification.requestPermission().then(answer,function(){set('bad')})}
if(can&&navigator.permissions)navigator.permissions.query({name:'notifications'}).then(function(q){q.onchange=function(){answer(Notification.permission)}}).catch(function(){});
function no(){try{sessionStorage.setItem(K,'1')}catch(x){}set('no')}
/* Seen before the ring's own listener, while the button still says what the guest tapped. */
document.addEventListener('click',function(e){var b=e.target.closest('#rg-b');if(b&&(st==='ask'||st==='missed')&&b.textContent!=='Yes')return ask();
 if(e.target.closest('#ask-y')){if(st==='on'){open=false;return big()}var r=$('rg-b');/* the same tap turns the ring on */if(r&&r.textContent!=='Yes'&&st==='ask')r.click();else ask()}
 else if(e.target.closest('#ask-n')){if(st==='ask'||st==='missed')return no();open=false;big()}
 else if(e.target.closest('#nt-n'))no();else if(e.target.closest('#nt-y'))ask()},true);
/* Allowed in the phone's settings meanwhile. */
document.addEventListener('visibilitychange',function(){if(!document.hidden&&(st==='off'||st==='missed')&&Notification.permission==='granted'&&$('nt'))join()});
/* Back on this page, or the order is finished: the notification has done its work. */
function clear(){if(!can||document.hidden)return;navigator.serviceWorker.getRegistration('/ring/').then(function(r){return r&&r.getNotifications({tag:me})}).then(function(l){(l||[]).forEach(function(n){n.close()})}).catch(function(){})}
document.addEventListener('visibilitychange',clear);new MutationObserver(function(){ui();big();clear()}).observe(main,{childList:true});
if(can&&$('nt')&&Notification.permission==='granted')join();ui();big();clear()})();`;

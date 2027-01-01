import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withTenant } from "../db/tenant.js";
import { errorPage, esc, newNonce, sendPage } from "../lib/html.js";
import { findShopBySlug } from "../menu/context.js";
import { MenuParams } from "../menu/schemas.js";
import { qrSvg } from "../owner/tables.js";
import { streamPings } from "./live.js";
import { pickupUrl } from "./owner.js";
import { pickupSettings } from "./orders.js";

/**
 * The counter screen: "Preparing" and "Ready" names on a TV or tablet, for guests whose phone is locked
 * or silent. Names appear only once staff accept the order. Its own secret link; it can change nothing.
 */
const Params = z.object({ slug: MenuParams.shape.slug, token: MenuParams.shape.token });

async function find(params: unknown) {
  const p = Params.safeParse(params);
  const shop = p.success ? await findShopBySlug(p.data.slug) : null;
  if (!p.success || !shop || shop.tier !== "full" || shop.status === "suspended") return null;
  const settings = await withTenant(shop.id, (tx) => pickupSettings(tx, shop.id));
  return settings && settings.screen_token === p.data.token ? { shop, settings } : null;
}

const SCRIPT = `(function(){var main=document.querySelector('main'),last=main.innerHTML,ac=null,t,busy=false;
function called(){var m={};main.querySelectorAll('.r[data-id]').forEach(function(e){m[e.dataset.id]=e.dataset.n});return m}
function ding(){if(!ac||ac.state!=='running')return;[[784,0],[988,.2],[1319,.4]].forEach(function(n){var o=ac.createOscillator(),g=ac.createGain(),s=ac.currentTime+n[1];o.type='triangle';o.frequency.value=n[0];g.gain.setValueAtTime(.0001,s);g.gain.exponentialRampToValueAtTime(.8,s+.02);g.gain.exponentialRampToValueAtTime(.0001,s+.7);o.connect(g);g.connect(ac.destination);o.start(s);o.stop(s+.75)})}
function snd(){var b=document.getElementById('snd');if(b)b.hidden=!!(ac&&ac.state==='running')}
function audio(){try{if(!ac){ac=new(window.AudioContext||window.webkitAudioContext)();ac.onstatechange=snd}ac.resume().then(snd,function(){})}catch(e){}}
function stay(){if(navigator.wakeLock&&!document.hidden)navigator.wakeLock.request('screen').catch(function(){})}
function next(ms){clearTimeout(t);t=setTimeout(check,ms)}
function check(){if(busy)return next(300);busy=true;var wait=15000;fetch(location.pathname,{cache:'no-store'}).then(function(r){if(!r.ok)throw 0;return r.text()}).then(function(h){
 var m=new DOMParser().parseFromString(h,'text/html').querySelector('main');if(!m)throw 0;document.body.classList.remove('off');if(m.innerHTML===last)return;
 var was=called();last=m.innerHTML;main.innerHTML=last;var now=called(),fresh=false;Object.keys(now).forEach(function(k){if(was[k]!==now[k]){fresh=true;main.querySelector('.r[data-id="'+k+'"]').classList.add('new')}});if(fresh)ding()
 }).catch(function(){document.body.classList.add('off');wait=5000}).then(function(){busy=false;next(wait)})}
function connect(){if(!window.EventSource)return;var es=new EventSource(location.pathname+'/live');es.onmessage=function(){next(50)};es.onerror=function(){if(es.readyState===2)setTimeout(connect,10000)}}
document.addEventListener('pointerdown',function(){audio();stay()});document.addEventListener('visibilitychange',stay);window.addEventListener('online',check);audio();stay();connect();next(15000)})();`;

const CSS = `html,body{height:100%}body{display:flex;flex-direction:column;background:#141417;color:#fff;overflow:hidden}
.hd{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:2.2vh 2.5vw;font:italic 900 clamp(1.2rem,2.6vw,2.6rem) var(--display)}.hd button{font:700 1rem var(--font);border:1px solid #55555f;background:none;color:#fff;border-radius:999px;padding:8px 18px;cursor:pointer}
main{flex:1;min-height:0;max-width:none;width:100%;margin:0;padding:0 2.5vw 2.5vh;display:grid;grid-template-columns:1fr 1.35fr;gap:2vw}
.col{background:#212127;border-radius:28px;padding:2.4vh 1.8vw;overflow:hidden;min-height:0}.col.rd{background:#166534}.col h2{margin:0 0 1.6vh;font:800 clamp(1.1rem,2.3vw,2.2rem) var(--display)}
.ls{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,15vw),1fr));gap:1.2vh 1vw}.rd .ls{grid-template-columns:repeat(auto-fill,minmax(min(100%,22vw),1fr))}
.p,.r{border-radius:16px;padding:1.2vh 1.1vw;background:#2E2E36;font:700 clamp(1.1rem,2vw,2rem)/1.15 var(--display);overflow-wrap:anywhere}.p small,.r small{display:block;font-size:.6em;opacity:.7;font-weight:700}
.r{background:#fff;color:#14532D;font:italic 900 clamp(1.6rem,3.6vw,3.8rem)/1.05 var(--display)}.r.new{animation:in 1s ease-in-out 5}@keyframes in{50%{background:#FDE68A;transform:scale(1.03)}}
.no{opacity:.6;font-weight:600;font-size:1.3rem}.ft{display:flex;align-items:center;gap:1.5vw;margin:0 2.5vw 2.5vh;font:700 clamp(1rem,1.7vw,1.6rem) var(--display)}.ft svg{width:13vh;height:13vh;border-radius:12px;display:block}
.net{display:none}.off .net{display:block;color:#FCA5A5}
@media(max-width:700px){body{overflow:auto}main{grid-template-columns:1fr;flex:none}.rd{order:-1}.ls,.rd .ls{grid-template-columns:1fr 1fr}}
@media(prefers-reduced-motion:reduce){.r.new{animation:none}}`;

export async function pickupScreenRoutes(app: FastifyInstance): Promise<void> {
  app.get("/p/:slug/screen/:token", async (req, reply) => {
    const found = await find(req.params);
    if (!found) return errorPage(reply, 404, "Not found", "This screen link is not in use. The owner finds the right one in Settings.");
    const { shop, settings } = found;
    const rows = await withTenant(shop.id, (tx) =>
      tx.order.findMany({
        where: { status: "preparing", OR: [{ pickup: { isNot: null }, NOT: { phone: { kind: "eat_in" } } }, { session: { is_pickup: false }, ...(settings.ring_tables ? {} : { call: { isNot: null } }) }] },
        include: { pickup: true, call: true, table: { select: { label: true } } },
        orderBy: { accepted_at: "asc" },
        take: 80,
      }),
    );
    const who = (o: (typeof rows)[number]) => esc(o.pickup ? o.pickup.name : `Table ${o.table.label}`);
    const ready = rows.filter((o) => o.call).sort((a, b) => b.call!.ready_at.getTime() - a.call!.ready_at.getTime());
    const cooking = rows.filter((o) => !o.call);
    const list = (html: string[], none: string) => (html.length ? `<div class="ls">${html.join("")}</div>` : `<p class="no">${none}</p>`);
    const nonce = newNonce();
    return sendPage(reply, {
      title: `${shop.name}, orders`,
      css: CSS,
      nonce,
      refreshSeconds: 15,
      body: `<div class="hd"><span>${esc(shop.name)}</span><button type="button" id="snd">Tap for sound</button></div>
<main><section class="col"><h2>Preparing</h2>${list(cooking.map((o) => `<div class="p">${who(o)}<small>#${esc(o.short_code)}</small></div>`), "No orders right now")}</section>
<section class="col rd"><h2>Ready, please collect</h2>${list(ready.map((o) => `<div class="r" data-id="${o.id}" data-n="${o.call!.calls}">${who(o)}<small>#${esc(o.short_code)}</small></div>`), "Your name shows here when it's ready")}</section></main>
<div class="ft">${settings.enabled ? `${await qrSvg(pickupUrl(shop, settings))}<span>Scan to order. We call your name when it's ready.</span>` : ""}<span class="net" role="status">No connection. Trying again.</span></div><script nonce="${nonce}">${SCRIPT}</script>`,
    });
  });

  app.get("/p/:slug/screen/:token/live", async (req, reply) => {
    const found = await find(req.params);
    if (!found) return errorPage(reply, 404, "Not found", "This screen link is not in use.");
    streamPings(req, reply, found.shop.id, (e) => e.type.startsWith("order."));
  });
}

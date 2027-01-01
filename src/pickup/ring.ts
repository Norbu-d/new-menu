import type { Order, PickupSettings, Shop, Table, TableSession } from "@prisma/client";
import type { Tx } from "../db/tenant.js";
import { esc } from "../lib/html.js";
import { pickupSettings } from "./orders.js";
import { PUSH_CARD, PUSH_CSS, PUSH_SCRIPT } from "./push.js";

/**
 * The "come and get it" call on a guest's phone, for pickup orders and (where the shop chose so) table
 * orders. What a web page can do, checked December 2026:
 *  - sound needs one tap on the page first, so there is a button for it. That is lost when the page is
 *    closed and opened again: no page may make a sound by itself then, so it asks for a tap;
 *  - iPhones mute page sound with the side switch unless the page asks for "playback" audio;
 *  - a locked phone stops the page. While the ring is on we ask the phone to keep its screen on (needs
 *    https), so it does not lock by itself. If the guest locks it or opens another app, it may stay
 *    silent, and the page rings as soon as they come back. Hence also the notification (push.ts) and the
 *    counter screen;
 *  - iPhones have no vibration for web pages, in any browser; Firefox on Android accepts it and does nothing.
 * No page can check that a phone really made a noise, so the guest tests the ring and says if it worked.
 * Once called, it rings until staff finish the order: Paid at pickup, or Collected when it is paid already
 * and for tables. The guest can only quiet it for a minute, so a forgotten order rings again.
 */
export const RING_CSS = `.rg{display:flex;align-items:center;gap:14px}.rg p{margin:0;font-size:.9rem;color:var(--ink2)}.rg b{display:block;font:800 1rem var(--display);color:var(--ink)}.rg{flex-wrap:wrap}.rg p{flex:1 1 60%}.rg .rb{display:flex;gap:10px;width:100%}.rg .btn{flex:1;padding:13px 10px}.rg .btn[hidden]{display:none}.rg.bad .bell{background:#FFF3E3;color:#9A3412}
.rg .bell{flex:none;width:44px;height:44px;border-radius:14px;display:grid;place-items:center;background:#ECF7EF;color:#166534}.bell svg{width:24px;height:24px}
.rdy{background:#166534;border-color:#166534;color:#fff;text-align:center;padding:22px 16px}.rdy h2{margin:0;font:italic 900 1.6rem/1.1 var(--display)}.rdy p{margin:8px 0 0;opacity:.9}
#pick{position:fixed;inset:0;z-index:60;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center;color:#fff;background:#166534}
#pick .bell{width:104px;height:104px;border-radius:50%;background:#fff;color:#166534;display:grid;place-items:center;animation:shake 1s ease-in-out infinite}#pick .bell svg{width:56px;height:56px}
#pick b{font:italic 900 clamp(2.6rem,14vw,4.6rem)/1 var(--display);overflow-wrap:anywhere}#pick span{font:800 1.5rem var(--display)}#pick p{margin:0;font-size:1.35rem;font-weight:700;line-height:1.3;max-width:18em}
#pick .mute{background:#FEF3C7;color:#7C2D12;border-radius:14px;padding:12px 18px;font:800 1.1rem var(--display)}#pick em{font-style:normal;opacity:.9;max-width:20em;line-height:1.4}#pick button{margin-top:14px;border:0;border-radius:999px;padding:18px 40px;font:800 1.15rem var(--display);background:#fff;color:#166534;cursor:pointer}
@keyframes shake{0%,50%,100%{transform:rotate(0)}10%,30%{transform:rotate(-14deg)}20%,40%{transform:rotate(14deg)}}${PUSH_CSS}`;

const BELL = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2.2 2.2 0 0 0 4 0"/></svg>`;

const UNTIL = { paid: "you have paid", collected: "staff give you the order" } as const;

/** Top of the page while waiting (the ring button) or once called. `calls` going up is what rings. */
export function ringCard(a: { calls: number; who: string; code: string; until: "paid" | "collected" }): string {
  if (a.calls > 0) {
    return `<section class="card rdy" id="call" data-calls="${a.calls}" data-who="${esc(a.who)}" data-code="#${esc(a.code)}" data-until="${a.until}"><h2>Come pick up your order at the counter</h2><p>Say ${esc(a.who)} or #${esc(a.code)}. Your phone keeps ringing until ${UNTIL[a.until]}.</p></section>`;
  }
  return `<section class="card rg" id="rg"><span class="bell">${BELL}</span><p><b id="rg-h">Turn on your ring</b><span id="rg-t">Your phone rings when the food is ready. Tap to hear it, and keep this page open.</span></p><div class="rb"><button type="button" class="btn" id="rg-b">Turn on the ring</button><button type="button" class="btn ghost" id="rg-n" hidden>No</button></div></section>${PUSH_CARD}`;
}

/** Works beside STATUS_SCRIPT (orders/status.ts), which swaps in the new <main> on an "online" event. */
const RING_SCRIPT = `(function(){
function waiting(){return !!($('rg')||$('call'))}
var main=document.querySelector('main'),K='quiet:'+location.pathname,T='ring-test',ac=null,lock=null,want=false,loop=null,title=document.title,es=null,seen=Date.now(),
buzz=!!navigator.vibrate&&navigator.maxTouchPoints>0&&!/Firefox/.test(navigator.userAgent),state=load(T)||'new';
function load(k){try{return localStorage.getItem(k)}catch(e){return null}}
function save(k,v){try{if(v)localStorage.setItem(k,v);else localStorage.removeItem(k)}catch(e){}}
function $(i){return document.getElementById(i)}
function live(){return !!(ac&&ac.state==='running')}
function audio(){try{if(navigator.audioSession)navigator.audioSession.type='playback'}catch(e){}
 try{if(!ac){ac=new(window.AudioContext||window.webkitAudioContext)();ac.onstatechange=ui}if(ac.state!=='running')ac.resume().then(ui,function(){})}catch(e){}}
/* A tap is the only sure moment to start sound. iPhones can leave the old player stuck after another app
   used the sound, so a player that is not running is replaced. */
function tap(){want=true;if(ac&&ac.state!=='running'){ac.onstatechange=null;try{ac.close()}catch(e){}ac=null}audio();stay()}
function tone(f,at,len){var o=ac.createOscillator(),g=ac.createGain(),t=ac.currentTime+at;o.type='triangle';o.frequency.value=f;g.gain.setValueAtTime(.0001,t);
 g.gain.exponentialRampToValueAtTime(.9,t+.02);g.gain.exponentialRampToValueAtTime(.0001,t+len);o.connect(g);g.connect(ac.destination);o.start(t);o.stop(t+len+.05)}
function chime(){if(live())[[784,0],[988,.18],[1319,.36],[784,.8],[988,.98],[1319,1.16]].forEach(function(n){tone(n[0],n[1],.5)});if(navigator.vibrate)try{navigator.vibrate([400,150,400,150,600])}catch(e){}}
function stay(){if(!want||lock||document.hidden||!navigator.wakeLock||!waiting())return;navigator.wakeLock.request('screen').then(function(l){lock=l;ui();l.addEventListener('release',function(){lock=null;ui()})},function(){})}
function set(st){state=st;save(T,st==='ok'?st:'');ui()}
function ui(){var m=document.querySelector('#pick .mute');if(m)m.hidden=live();var b=$('rg-b'),n=$('rg-n');if(!b)return;var h='Turn on your ring',t='Your phone rings when the food is ready. Tap to hear it'+('PushManager'in window&&window.Notification&&Notification.permission==='default'?'. If your phone asks about notifications, tap Allow.':', and keep this page open.'),x='Turn on the ring',no='';
 if(state==='ask'){h=buzz?'Did it ring and buzz?':'Did it ring?';t='This is how your phone calls you.'+(buzz?'':' This phone cannot buzz from a web page, so keep the volume up.');x='Yes';no='No'}
 else if(state==='bad'){h='Let us fix it';t='Turn the volume up, turn off silent mode'+(buzz?' and Do Not Disturb':'')+', then test again. Still nothing? Watch the counter screen or stay near the counter.';x='Test again'}
 else if(state==='ok'&&live()){h='Your ring works';t=(lock?'Keep this page open. Your screen stays on until the food is ready.':'Keep this page open and your screen on. A locked phone may stay silent.');x='Test again'}
 else if(state==='ok'){h='Your ring is off';t='This page was opened again, so your phone needs one tap before it can ring.'}
 $('rg').classList.toggle('bad',state==='bad');b.classList.toggle('ghost',state==='ok'&&live());
 [['rg-h',h],['rg-t',t],['rg-b',x],['rg-n',no]].forEach(function(a){if($(a[0]).textContent!==a[1])$(a[0]).textContent=a[1]});n.hidden=!no}
function test(){tap();var t=0,i=setInterval(function(){if(live()){clearInterval(i);chime();set('ask')}else if(++t>30){clearInterval(i);set('bad')}},50)}
function stop(){clearInterval(loop);loop=null;document.title=title;var p=$('pick');if(p)p.remove();if(navigator.vibrate)try{navigator.vibrate(0)}catch(e){}}
function quiet(){try{return JSON.parse(load(K)||'{}')}catch(e){return{}}}
/* Rings until the server page has no call any more. With no connection it cannot know that the order was
   finished, so after two minutes without news it falls silent and only shows the screen. */
function news(){var n=$('net');if(!n||n.hidden)seen=Date.now();return Date.now()-seen<120000}
function look(){ui();if(!waiting()){stop();save(K,'');if(es)es.close();if(lock)lock.release();return}
 var c=$('call');if(!c)return stop();var n=+c.dataset.calls,q=quiet();if(q.n===n&&Date.now()<q.until)return;
 var p=$('pick');if(p&&+p.dataset.n===n)return;stop();
 p=document.createElement('div');p.id='pick';p.dataset.n=n;p.setAttribute('role','alertdialog');p.setAttribute('aria-label','Your order is ready');
 p.innerHTML='<div class="bell">${BELL}</div><b></b><span></span><p>Come pick up your order at the counter</p><div class="mute">The sound is off. Tap here to hear the ring.</div><em></em><button type="button">I am coming</button>';
 p.querySelector('b').textContent=c.dataset.who;p.querySelector('span').textContent=c.dataset.code;
 p.querySelector('em').textContent='Rings until '+(c.dataset.until==='paid'?'you have paid':'staff give you the order')+'. The button makes it quiet for 1 minute.';
 p.querySelector('button').addEventListener('click',function(){save(K,JSON.stringify({n:n,until:Date.now()+60000}));stop()});document.body.appendChild(p);ui();p.querySelector('button').focus();
 var k=0;function go(){if(!news())return;if(!live())audio();chime()}go();loop=setInterval(function(){k++;document.title=k%2?'READY! '+c.dataset.code:title;go()},2500)}
setInterval(function(){news();if($('call')&&!$('pick'))look()},1000);
function kick(){window.dispatchEvent(new Event('online'))}
function connect(){if(!window.EventSource||!waiting())return;es=new EventSource(location.pathname+'/live');
 es.onmessage=function(){kick();setTimeout(kick,1500)};es.onerror=function(){if(es.readyState===2)setTimeout(connect,10000)}}
['pointerdown','touchend','click'].forEach(function(t){document.addEventListener(t,function(){if(!want||!live())tap()},true)});
/* Made quiet in another tab: quiet here too. */
window.addEventListener('storage',function(e){if(e.key===K&&e.newValue)stop()});
document.addEventListener('click',function(e){if(e.target.closest('#rg-n'))set('bad');else if(e.target.closest('#rg-b')){if(state==='ask')set('ok');else test()}});
document.addEventListener('visibilitychange',function(){if(document.hidden)return;if(want){audio();stay()}kick()});
new MutationObserver(look).observe(main,{childList:true});audio();look();connect()})();`;

/**
 * A guest who goes back to the menu, or orders a second time, leaves the page that rings. Or closes the
 * tab and scans the code again. So this phone remembers its waiting orders for half a day, looks at them from the menu too, and returns to the one that is called.
 * The cart is kept (cartScript), so nothing chosen is lost.
 */
const WATCH_SCRIPT = `(function(){var K='ring-wait',me=location.pathname;
function get(){try{return JSON.parse(localStorage.getItem(K)||'[]').filter(function(x){return Date.now()-x.t<432e5})}catch(e){return[]}}
function set(p,on){var a=get().filter(function(x){return x.p!==p});if(on)a.push({p:p,t:Date.now()});try{localStorage.setItem(K,JSON.stringify(a.slice(-8)))}catch(e){}}
if(document.getElementById('rg')||document.getElementById('call'))set(me,true);
function tick(){var al=document.querySelector('[data-also]');if(al&&!get().some(function(x){return x.p===al.dataset.also}))set(al.dataset.also,true);var s=document.getElementById('send');if(document.getElementById('pick')||(s&&s.disabled))return;
 get().forEach(function(x){var p=x.p;if(p===me)return;fetch(p,{cache:'no-store'}).then(function(r){return r.ok?r.text():r.status===404?'':Promise.reject()}).then(function(h){
  var d=new DOMParser().parseFromString(h,'text/html'),c=d.getElementById('call');
  if(!c&&!d.getElementById('rg'))return set(p,false);
  if(!c||document.getElementById('pick'))return;var q={};try{q=JSON.parse(localStorage.getItem('quiet:'+p)||'{}')}catch(e){}
  if(q.n!==+c.dataset.calls||Date.now()>=q.until)location.href=p}).catch(function(){})})}
setInterval(tick,8000);document.addEventListener('visibilitychange',function(){if(!document.hidden)tick()});tick()})();`;
export const watchScript = (nonce: string) => `<script nonce="${nonce}">${WATCH_SCRIPT}</script>`;
export const ringScript = `<script nonce="__NONCE__">${RING_SCRIPT}${WATCH_SCRIPT}${PUSH_SCRIPT}</script>`;

export function stepList(labels: string[], reached: number): string {
  return `<ol class="steps">${labels.map((l, i) => `<li class="${i < reached ? "done" : i === reached ? "now" : ""}"${i === reached ? ' aria-current="step"' : ""}><span class="dot"></span>${l}</li>`).join("")}</ol>`;
}

export type TableRing = { top: string; steps: string | null; script: string; css: string };

/** Extra parts for a table order's page. Null unless this shop calls its tables, so the page is otherwise unchanged. */
export async function ringOnTablePage(tx: Tx, order: Order & { table: Table; session: TableSession; shop: Shop }): Promise<TableRing | null> {
  if (order.session.is_pickup || order.session.status !== "open") return null;
  const s: PickupSettings | null = await pickupSettings(tx, order.shop_id);
  const call = s && (await tx.orderCall.findUnique({ where: { order_id: order.id } }));
  if (!s?.ring_tables && !call) return null; // a guest who was already called is called until the end
  const base = { script: ringScript, css: RING_CSS };
  if (order.status === "cancelled" || order.status === "served") {
    return { ...base, top: "", steps: order.status === "served" ? stepList(["Received", "Preparing", "Ready", "Collected"], 3) : null };
  }
  return {
    ...base,
    top: ringCard({ calls: call?.calls ?? 0, who: `Table ${order.table.label}`, code: order.short_code, until: "collected" }),
    steps: stepList(["Received", "Preparing", "Ready", "Collected"], call ? 2 : order.status === "preparing" ? 1 : 0),
  };
}

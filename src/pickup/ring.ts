import type { Order, PickupSettings, Shop, Table, TableSession } from "@prisma/client";
import type { Tx } from "../db/tenant.js";
import { esc } from "../lib/html.js";
import { pickupSettings } from "./orders.js";

/**
 * The "come and get it" call on a guest's phone, for pickup orders and (where the shop chose so) table
 * orders. What a web page can do, checked December 2026:
 *  - sound needs one tap on the page first, so there is a button for it;
 *  - iPhones mute page sound with the side switch unless the page asks for "playback" audio;
 *  - a locked phone stops the page. While the ring is on we ask the phone to keep its screen on (needs
 *    https), so it does not lock by itself. If the guest locks it or opens another app, it may stay
 *    silent, and the page rings as soon as they come back. Hence also the counter screen.
 */
export const RING_CSS = `.rg{display:flex;align-items:center;gap:14px}.rg p{margin:0;font-size:.9rem;color:var(--ink2)}.rg b{display:block;font:800 1rem var(--display);color:var(--ink)}.rg .btn{flex:none;padding:12px 18px}
.rg .bell{flex:none;width:44px;height:44px;border-radius:14px;display:grid;place-items:center;background:#ECF7EF;color:#166534}.bell svg{width:24px;height:24px}
.rdy{background:#166534;border-color:#166534;color:#fff;text-align:center;padding:22px 16px}.rdy h2{margin:0;font:italic 900 1.6rem/1.1 var(--display)}.rdy p{margin:8px 0 0;opacity:.9}
#pick{position:fixed;inset:0;z-index:60;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center;color:#fff;background:#166534}
#pick .bell{width:104px;height:104px;border-radius:50%;background:#fff;color:#166534;display:grid;place-items:center;animation:shake 1s ease-in-out infinite}#pick .bell svg{width:56px;height:56px}
#pick b{font:italic 900 clamp(2.6rem,14vw,4.6rem)/1 var(--display);overflow-wrap:anywhere}#pick span{font:800 1.5rem var(--display)}#pick p{margin:0;font-size:1.35rem;font-weight:700;line-height:1.3;max-width:18em}
#pick button{margin-top:14px;border:0;border-radius:999px;padding:18px 40px;font:800 1.15rem var(--display);background:#fff;color:#166534;cursor:pointer}
@keyframes shake{0%,50%,100%{transform:rotate(0)}10%,30%{transform:rotate(-14deg)}20%,40%{transform:rotate(14deg)}}`;

const BELL = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2.2 2.2 0 0 0 4 0"/></svg>`;

/** Top of the page while waiting (the ring button) or once called. `calls` going up is what rings. */
export function ringCard(a: { calls: number; who: string; code: string }): string {
  if (a.calls > 0) {
    return `<section class="card rdy" id="call" data-calls="${a.calls}" data-who="${esc(a.who)}" data-code="#${esc(a.code)}"><h2>Come pick up your order at the counter</h2><p>Say ${esc(a.who)} or #${esc(a.code)}.</p></section>`;
  }
  return `<section class="card rg" id="rg"><span class="bell">${BELL}</span><p style="flex:1"><b id="rg-h">Your phone rings when it's ready</b><span id="rg-t">Tap to turn on the sound, and keep this page open.</span></p><button type="button" class="btn" id="rg-b">Turn on</button></section>`;
}

/** Works beside STATUS_SCRIPT (orders/status.ts), which swaps in the new <main> on an "online" event. */
const RING_SCRIPT = `(function(){
function waiting(){return !!($('rg')||$('call'))}
var main=document.querySelector('main'),K='rung:'+location.pathname,ac=null,lock=null,want=false,loop=null,title=document.title,es=null;
function $(i){return document.getElementById(i)}
function live(){return !!(ac&&ac.state==='running')}
function audio(){try{if(navigator.audioSession)navigator.audioSession.type='playback'}catch(e){}
 try{if(!ac){ac=new(window.AudioContext||window.webkitAudioContext)();ac.onstatechange=ui}if(ac.state!=='running')ac.resume().then(ui,function(){})}catch(e){}}
function tone(f,at,len){var o=ac.createOscillator(),g=ac.createGain(),t=ac.currentTime+at;o.type='triangle';o.frequency.value=f;g.gain.setValueAtTime(.0001,t);
 g.gain.exponentialRampToValueAtTime(.9,t+.02);g.gain.exponentialRampToValueAtTime(.0001,t+len);o.connect(g);g.connect(ac.destination);o.start(t);o.stop(t+len+.05)}
function chime(){if(live())[[784,0],[988,.18],[1319,.36],[784,.8],[988,.98],[1319,1.16]].forEach(function(n){tone(n[0],n[1],.5)});if(navigator.vibrate)try{navigator.vibrate([400,150,400,150,600])}catch(e){}}
function stay(){if(!want||lock||document.hidden||!navigator.wakeLock||!waiting())return;navigator.wakeLock.request('screen').then(function(l){lock=l;ui();l.addEventListener('release',function(){lock=null;ui()})},function(){})}
function ui(){var b=$('rg-b');if(!b)return;b.hidden=live();if(!live())return;$('rg-h').textContent='The ring is on';
 $('rg-t').textContent=lock?'Keep this page open. Your screen stays on until the order is ready.':'Keep this page open and your screen on. A locked phone may stay silent.'}
function stop(){clearInterval(loop);loop=null;document.title=title;var p=$('pick');if(p)p.remove();if(navigator.vibrate)try{navigator.vibrate(0)}catch(e){}}
function look(){ui();if(!waiting()){stop();if(es)es.close();if(lock)lock.release();return}
 var c=$('call'),n=c?+c.dataset.calls:0;if(!n)return;if(n<=+(sessionStorage.getItem(K)||0))return;
 var p=$('pick');if(p&&+p.dataset.n===n)return;stop();
 p=document.createElement('div');p.id='pick';p.dataset.n=n;p.setAttribute('role','alertdialog');p.setAttribute('aria-label','Your order is ready');
 p.innerHTML='<div class="bell">${BELL}</div><b></b><span></span><p>Come pick up your order at the counter</p><button type="button">I am coming</button>';
 p.querySelector('b').textContent=c.dataset.who;p.querySelector('span').textContent=c.dataset.code;
 p.querySelector('button').addEventListener('click',function(){sessionStorage.setItem(K,n);stop()});document.body.appendChild(p);p.querySelector('button').focus();
 var k=0;chime();loop=setInterval(function(){k++;document.title=k%2?'READY! '+c.dataset.code:title;if(k<48)chime()},2500)}
function kick(){window.dispatchEvent(new Event('online'))}
function connect(){if(!window.EventSource||!waiting())return;es=new EventSource(location.pathname+'/live');
 es.onmessage=function(){kick();setTimeout(kick,1500)};es.onerror=function(){if(es.readyState===2)setTimeout(connect,10000)}}
document.addEventListener('pointerdown',function(){want=true;audio();stay()},true);
document.addEventListener('click',function(e){if(!e.target.closest('#rg-b'))return;want=true;audio();stay();var t=0,i=setInterval(function(){if(live()){chime();clearInterval(i)}else if(++t>20)clearInterval(i)},50)});
document.addEventListener('visibilitychange',function(){if(document.hidden)return;if(want){audio();stay()}kick()});
new MutationObserver(look).observe(main,{childList:true});audio();look();connect()})();`;

/**
 * A guest who goes back to the menu, or orders a second time, leaves the page that rings. So this tab
 * remembers its waiting orders, looks at them from the menu too, and returns to the one that is called.
 * The cart is kept (cartScript), so nothing chosen is lost.
 */
const WATCH_SCRIPT = `(function(){var K='ring-wait',me=location.pathname;
function get(){try{return JSON.parse(sessionStorage.getItem(K)||'[]')}catch(e){return[]}}
function set(p,on){var a=get().filter(function(x){return x!==p});if(on)a.push(p);sessionStorage.setItem(K,JSON.stringify(a.slice(-8)))}
if(document.getElementById('rg')||document.getElementById('call'))set(me,true);
function tick(){var s=document.getElementById('send');if(document.getElementById('pick')||(s&&s.disabled))return;
 get().forEach(function(p){if(p===me)return;fetch(p,{cache:'no-store'}).then(function(r){return r.ok?r.text():r.status===404?'':Promise.reject()}).then(function(h){
  var d=new DOMParser().parseFromString(h,'text/html'),c=d.getElementById('call');
  if(!c&&!d.getElementById('rg'))return set(p,false);
  if(c&&+c.dataset.calls>+(sessionStorage.getItem('rung:'+p)||0)&&!document.getElementById('pick'))location.href=p}).catch(function(){})})}
setInterval(tick,8000);document.addEventListener('visibilitychange',function(){if(!document.hidden)tick()});tick()})();`;
export const watchScript = (nonce: string) => `<script nonce="${nonce}">${WATCH_SCRIPT}</script>`;
export const ringScript = `<script nonce="__NONCE__">${RING_SCRIPT}${WATCH_SCRIPT}</script>`;

export function stepList(labels: string[], reached: number): string {
  return `<ol class="steps">${labels.map((l, i) => `<li class="${i < reached ? "done" : i === reached ? "now" : ""}"${i === reached ? ' aria-current="step"' : ""}><span class="dot"></span>${l}</li>`).join("")}</ol>`;
}

export type TableRing = { top: string; steps: string | null; script: string; css: string };

/** Extra parts for a table order's page. Null unless this shop calls its tables, so the page is otherwise unchanged. */
export async function ringOnTablePage(tx: Tx, order: Order & { table: Table; session: TableSession; shop: Shop }): Promise<TableRing | null> {
  if (order.session.is_pickup || order.session.status !== "open") return null;
  const s: PickupSettings | null = await pickupSettings(tx, order.shop_id);
  if (!s?.ring_tables) return null;
  const base = { script: ringScript, css: RING_CSS };
  if (order.status === "cancelled" || order.status === "served") {
    return { ...base, top: "", steps: order.status === "served" ? stepList(["Received", "Preparing", "Ready", "Collected"], 3) : null };
  }
  const call = await tx.orderCall.findUnique({ where: { order_id: order.id } });
  return {
    ...base,
    top: ringCard({ calls: call?.calls ?? 0, who: `Table ${order.table.label}`, code: order.short_code }),
    steps: stepList(["Received", "Preparing", "Ready", "Collected"], call ? 2 : order.status === "preparing" ? 1 : 0),
  };
}

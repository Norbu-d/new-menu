import type { MenuItem, Shop, Table } from "@prisma/client";
import { esc } from "../lib/html.js";
import { formatNu } from "../lib/money.js";
import type { SessionView } from "../orders/sessionView.js";
import { CART_SCRIPT } from "./cartScript.js";
import { BOOK_SCRIPT, BOOK_CSS } from "./bookScript.js";
import { PHOTO_CSS, PHOTO_SCRIPT } from "./photoScript.js";
import { dishPhoto, photoColor } from "./photos.js";
import { isDrinkSection } from "./drinks.js";
import { groupSizes } from "./sizes.js";
import { PICKER_CSS, renderPicker } from "./picker.js";
import { imageUrl } from "../media/images.js";
import { FOOD_CSS, foodCard, isHeld } from "../orders/drinksFirst.js";

const STATUS_LABEL: Record<string, string> = {
  pending: "Received",
  preparing: "Preparing",
  served: "Served",
  cancelled: "Cancelled",
};

/** How GST applies, said plainly: consumers are newly sensitive to it (GST live since 1 Jan 2026). */
export function gstNote(shop: Pick<Shop, "gst_registered" | "prices_include_gst" | "gst_rate">): string {
  if (!shop.gst_registered) return "";
  const rate = shop.gst_rate.toFixed(shop.gst_rate.mod(1).isZero() ? 0 : 2);
  return shop.prices_include_gst ? `Prices include ${rate}% GST.` : `Prices exclude GST. ${rate}% GST is added to the bill.`;
}

/**
 * The running bill: every order on this table's open session with status, and the total so far.
 * Always rendered open, never behind a tap: the customer is the auditor.
 */
export function renderBill(view: SessionView | null, shop: Shop, highlightOrderId?: string, opts: { folded?: boolean } = {}): string {
  if (!view || view.orders.length === 0) return "";
  const orders = view.orders
    .map((o) => {
      const lines = o.items
        .map(
          (i) =>
            i.qty === 0
              ? `<div class="bl rm"><span><s><b class="bq">${i.removed_qty}&times;</b> ${esc(i.name_snapshot)}</s> <span class="muted">removed, not charged</span></span><span class="num">${esc(formatNu(i.price_snapshot.mul(0)))}</span></div>`
              : `<div class="bl"><span><b class="bq">${i.qty}&times;</b> ${esc(i.name_snapshot)}${i.note ? ` <span class="muted">${esc(i.note)}</span>` : ""}${i.removed_qty ? ` <span class="muted">(${i.removed_qty} removed)</span>` : ""}</span><span class="num">${esc(formatNu(i.price_snapshot.mul(i.qty)))}</span></div>`,
        )
        .join("");
      const held = isHeld(o);
      const cls = o.status === "cancelled" ? " x" : o.id === highlightOrderId ? " mine" : "";
      return `<div class="o${cls}"><div class="oh"><b>#${esc(o.short_code)}</b><span class="st st-${held ? "held" : o.status}">${held ? "Waits for you" : STATUS_LABEL[o.status]}</span></div>${lines}</div>`;
    })
    .join("");
  const gstRow =
    shop.gst_registered && !view.gst.isZero()
      ? `<div class="tr muted"><span>GST${shop.prices_include_gst ? " (included)" : ""}</span><span class="num">${esc(formatNu(view.gst))}</span></div>`
      : "";
  // On the menu it is one line (title, count, total) that opens on a tap, so the menu stays in view;
  // the total itself is never hidden. On the order status page it starts open.
  // The order numbers are on that line too: a guest should never have to open anything to find theirs.
  const n = view.orders.length;
  const live = view.orders.filter((o) => o.status !== "cancelled").map((o) => `#${esc(o.short_code)}`);
  const which = live.length ? `${live.length === 1 ? "Order" : "Orders"} <span class="on">${live.join(", ")}</span>` : `${n} ${n === 1 ? "order" : "orders"}`;
  return `<details class="card bill"${opts.folded ? "" : " open"}><summary class="bh"><span class="bt"><b>Your table's bill so far</b><small>${which}${opts.folded ? " · tap to see" : ""}</small></span><span class="num bs">${esc(formatNu(view.total))}</span><span class="chev" aria-hidden="true"></span></summary>${orders}
<div class="tot">${shop.prices_include_gst ? "" : `<div class="tr muted"><span>Subtotal</span><span class="num">${esc(formatNu(view.subtotal))}</span></div>`}${gstRow}
<div class="tr big"><span>Total so far</span><span class="num">${esc(formatNu(view.total))}</span></div></div>
<p class="fine">Check this matches what you ordered. Cancelled orders and removed items are not charged. Any service charge is added at billing.</p></details>`;
}

/** Line icons for the category circles, picked from the category's name. Unknown names get a plate. */
const CAT_ICONS: [RegExp, string][] = [
  [/start|snack|appet|small\s*plate/i, "M15 3.5a5.5 5.5 0 0 1 5.5 5.5c0 3.6-3.4 6-6.8 6l-3.9 3.9a2.1 2.1 0 1 1-3-3l3.9-3.9c0-3.4 2-8.5 4.3-8.5zM9 15l-1.2-1.2"],
  [/momo|dumpl|shabal/i, "M3 15c0-4.4 4-8 9-8s9 3.6 9 8zM7.5 11.5c.8-1 .8-2.2.5-3.3M12 7V5M16.5 11.5c-.8-1-.8-2.2-.5-3.3M3 15h18"],
  [/drink|tea|coffee|juice|beverage|lassi|beer|wine|soda|shake|smoothie/i, "M5 8h11v6a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 10h2a2 2 0 0 1 0 4h-2M8 3v2M12 3v2"],
  [/side|salad|veg|green/i, "M5 19C5 11 11 5 19 5c0 8-6 14-14 14zM5 19l7-7"],
  [/rice|noodle|thukpa|soup|bowl|ramen|spaghetti|pasta|chowmein|bathup/i, "M3 12h18a9 9 0 0 1-18 0zM14 3l-3 9M19 4l-6 8"],
  [/dessert|sweet|ice|cake/i, "M8 10a4 4 0 1 1 8 0zM8 10l4 11 4-11"],
  [/main|curry|datshi|meat|chicken|pork|beef|fish|special/i, "M4 13h16a8 8 0 0 1-16 0zM12 13V9M8 6c0-2 2-2 2-4M14 6c0-2 2-2 2-4"],
];
const PLATE = "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z";
const svg = (d: string, cls = "") =>
  `<svg${cls ? ` class="${cls}"` : ""} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const catIcon = (cat: string) => svg(CAT_ICONS.find(([re]) => re.test(cat))?.[1] ?? PLATE);

/* "Sport" scheme: white ground, one hot red, near-black for the hero slab and small action buttons.
   Display type is heavy italic: it carries the energy so the rest can stay quiet. */
export const MENU_CSS = `
.top{background:#fff;border-bottom:1px solid var(--line)}
.top .in{max-width:792px;margin:0 auto;padding:12px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px}
.wm{font:italic 900 1.2rem/1.1 var(--display);letter-spacing:-.02em;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.wm i{color:var(--red);font-style:inherit}
.cartb{position:relative;flex:none;width:44px;height:44px;border-radius:14px;border:1px solid var(--line);background:#fff;color:var(--ink);display:grid;place-items:center;cursor:pointer;transition:transform .15s var(--ease)}
.cartb:active{transform:scale(.92)}.cartb svg{width:22px;height:22px}
.badge{position:absolute;top:-6px;right:-6px;min-width:21px;height:21px;padding:0 6px;border-radius:11px;background:var(--red);color:#fff;font:800 .72rem/21px var(--display);text-align:center;box-shadow:0 0 0 3px #fff;animation:pop .35s var(--ease)}
.search{margin:14px 0 0;display:flex;align-items:center;gap:10px;background:var(--soft);border:1px solid transparent;border-radius:16px;padding:0 16px;transition:border-color .2s,background .2s,box-shadow .2s}
.search:focus-within{background:#fff;border-color:var(--red);box-shadow:0 0 0 4px rgba(229,37,42,.12)}
.search svg{width:18px;height:18px;color:var(--muted);flex:none}.search input{flex:1;border:0;outline:0;font:inherit;padding:13px 0;background:transparent;color:var(--ink);min-width:0}
.hero{position:relative;overflow:hidden;margin:12px 0 0;border-radius:20px;padding:16px 18px;color:#fff;background:radial-gradient(120% 140% at 100% 0,#3A1416 0,transparent 55%),linear-gradient(135deg,#1B1B21,#2B2B33);box-shadow:0 18px 40px rgba(20,20,23,.25);}
.hero::before{content:"";position:absolute;right:-30px;top:-40px;width:150px;height:150px;border-radius:50%;background:radial-gradient(circle,rgba(229,37,42,.55),transparent 65%)}
.hero-ph{position:absolute;right:-14px;top:50%;width:96px;height:96px;margin-top:-48px;border-radius:50%;object-fit:cover;border:4px solid rgba(255,255,255,.1);box-shadow:0 22px 44px rgba(0,0,0,.5)}
.hero.has-ph{padding-right:96px}
.hero.has-cover{min-height:120px;display:flex;flex-direction:column;justify-content:flex-end}
.hero.has-cover::before{display:none}
.hero-cover{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.hero.has-cover::after{content:"";position:absolute;inset:0;background:linear-gradient(0deg,rgba(20,20,23,.88),rgba(20,20,23,.25) 70%)}
.hero.has-cover > :not(.hero-cover){position:relative;z-index:1}
.brand{display:flex;align-items:center;gap:10px;min-width:0}
.logo{width:40px;height:40px;border-radius:12px;object-fit:contain;background:#fff;box-shadow:0 0 0 1px var(--line);flex:none}
.ds{margin:3px 4px 0;font-size:.78rem;line-height:1.35;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.hero .art{position:absolute;right:-4px;bottom:-12px;width:92px;height:92px;color:rgba(255,255,255,.9);transform:rotate(-12deg);stroke-width:1.2}
.hl{position:relative;font:italic 900 1.4rem/1.05 var(--display);letter-spacing:-.02em;text-transform:uppercase;margin:0}
.hl em{font-style:inherit;color:var(--red)}
.hs{position:relative;margin:6px 0 0;font-size:.85rem;line-height:1.35;color:rgba(255,255,255,.75)}
.cta{position:relative;display:inline-flex;align-items:center;gap:8px;margin-top:16px;padding:11px 18px;border-radius:999px;background:var(--red);color:#fff;font:700 .92rem var(--display);text-decoration:none;box-shadow:0 10px 22px rgba(229,37,42,.4);transition:transform .15s var(--ease)}
.cta:active{transform:scale(.96)}.cta svg{width:16px;height:16px}
.meta{margin:10px 2px 0;font-size:.8rem;color:var(--muted)}
.srow{display:flex;gap:8px;margin-top:14px}.srow .search{flex:1;min-width:0;margin:0}
.vegt{flex:none;display:flex;align-items:center;gap:7px;border:1px solid var(--line);background:#fff;border-radius:16px;padding:0 14px;font:600 .88rem var(--font);color:var(--ink2);cursor:pointer;transition:background .2s,color .2s,border-color .2s}
.vegt[aria-pressed="true"]{background:#ECF7EF;border-color:#BFE3C9;color:#166534}
.tabs{position:sticky;top:0;z-index:6;margin:12px -16px 0;background:#fff;border-bottom:1px solid var(--line);box-shadow:0 8px 16px -12px rgba(20,20,23,.18)}
.tabs-in{flex:1;min-width:0;display:flex;gap:8px;overflow-x:auto;scrollbar-width:none;padding:10px 16px;max-width:792px;margin:0 auto;overscroll-behavior-x:contain}
.tabs-in::-webkit-scrollbar{display:none}
.tab{flex:none;display:flex;align-items:center;gap:8px;padding:4px 15px 4px 4px;border-radius:999px;background:var(--soft);color:var(--ink2);text-decoration:none;font-weight:650;font-size:.9rem;transition:background .25s,color .25s,box-shadow .25s}
.tab .ti{width:32px;height:32px;border-radius:50%;display:grid;place-items:center;background:#fff;transition:background .25s}
.tab .ti svg{width:19px;height:19px}
.tab.on{background:var(--red);color:#fff;box-shadow:0 6px 14px rgba(229,37,42,.28)}.tab.on .ti{background:rgba(255,255,255,.2)}
.tab:active{transform:scale(.96)}
.cat{scroll-margin-top:62px;margin-top:4px}
.cat:last-of-type{min-height:calc(100vh - 170px)}
.ch{display:flex;justify-content:space-between;align-items:baseline;margin:14px 2px 10px}
.ch h2{font:italic 900 1.25rem/1.2 var(--display);letter-spacing:-.015em;margin:0}.ch span{font-size:.82rem;color:var(--muted);font-weight:600}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));grid-auto-flow:dense;gap:12px}
@media(min-width:620px){.grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
.it{min-width:0;background:#fff;border:1px solid var(--line);border-radius:20px;padding:8px 8px 12px;display:flex;flex-direction:column;position:relative;box-shadow:0 6px 18px rgba(20,20,23,.05);transition:border-color .2s}
.it.in{border-color:var(--red);box-shadow:0 0 0 1px var(--red),0 6px 18px rgba(20,20,23,.05)}
.tile{height:124px;border-radius:14px;overflow:hidden;position:relative}
.tile.ph{background:var(--soft)}.tile img{width:100%;height:100%;object-fit:cover;display:block;}
.bdg{position:absolute;top:14px;left:14px;padding:3px 9px;border-radius:7px;font:700 .68rem/1.4 var(--font);color:#fff;background:var(--ink)}
.bdg.best{background:var(--red)}
.nm{font-weight:700;margin:10px 4px 0;line-height:1.25;font-size:.95rem}.dz{display:block;font-size:.82rem;color:var(--muted);font-weight:500;margin-top:1px}
.sub{display:flex;align-items:center;gap:6px;margin:3px 4px 0;font-size:.76rem;color:var(--muted)}
.veg{width:12px;height:12px;border-radius:3px;border:1.5px solid var(--leaf);display:grid;place-items:center;flex:none}
.veg::after{content:"";width:5px;height:5px;border-radius:50%;background:var(--leaf)}.veg.nv{border-color:var(--red)}.veg.nv::after{background:var(--red)}
.ft{display:flex;align-items:center;justify-content:space-between;margin:auto 4px 0;padding-top:6px;gap:6px;flex-wrap:wrap}
.pr{font:800 1.02rem var(--display);color:var(--ink);font-variant-numeric:tabular-nums;white-space:nowrap}
.it.row{grid-column:1/-1;flex-direction:row;align-items:center;gap:12px;padding:9px 11px 9px 12px;border-radius:16px;box-shadow:none}
.it.grp{grid-column:1/-1;flex-direction:row;gap:12px;padding:10px 11px 10px 10px}.it.grp .tile{flex:none;width:104px;height:104px}
@media(max-width:379px){.it.grp .tile{width:76px;height:76px}}
.tx{flex:1;min-width:0}.tx .nm{margin:0}.tx .ds,.tx .sub{margin-left:0;margin-right:0}.tx .pr{font-size:.95rem;color:var(--ink)}
.tx .bdg{position:static;display:inline-block;margin-left:7px;vertical-align:1px;white-space:nowrap}
.vr{display:flex;align-items:center;gap:8px;min-height:50px;border-top:1px solid var(--line)}.pr + .vr{margin-top:8px}.vl{flex:1;min-width:0;display:flex;flex-direction:column;line-height:1.25}.vn{font-weight:650;font-size:.9rem}.vp{font:800 .9rem var(--display);font-variant-numeric:tabular-nums;white-space:nowrap}
.qty{display:flex;align-items:center;gap:2px;border-radius:12px;transition:background .2s}
.it .ft .qty{position:absolute;right:14px;top:82px}
.qty button{width:44px;height:44px;border-radius:11px;border:0;background:var(--ink);color:#fff;font:700 1.15rem/1 var(--display);display:grid;place-items:center;cursor:pointer;box-shadow:0 6px 14px rgba(20,20,23,.22);transition:transform .12s var(--ease),background .2s}
.qty button:active{transform:scale(.86)}
.qty .q,.qty [data-d="-1"]{display:none}.in .qty{background:#fff;padding:3px;border-radius:14px;box-shadow:0 4px 14px rgba(20,20,23,.22)}#lines .in .qty,#lines .qty{background:var(--soft);box-shadow:none}.in .qty .q,.in .qty [data-d="-1"]{display:grid}
.in .qty button{width:40px;height:40px}.it.in .ft .qty{right:11px;top:81px}.in .qty button:last-child{background:var(--red);box-shadow:none}
.in .qty [data-d="-1"]{background:#fff;color:var(--ink);box-shadow:none}.q{min-width:1.3em;text-align:center;font-weight:800;place-items:center;font-size:.92rem}
.so{opacity:.55}.so .tile{filter:grayscale(1)}.tag{font-size:.74rem;font-weight:700;color:var(--muted);background:var(--soft);border-radius:8px;padding:4px 8px}
.credit{text-align:center;font-size:.78rem;margin:28px 0 0}.credit a{color:var(--muted)}
#none,.empty{text-align:center;color:var(--muted);padding:30px 0}
.sent{background:#ECF7EF;border-color:#CDEBD5}.sent h2{color:#166534;margin:0 0 4px;font:800 1.05rem var(--display)}
.bill{margin-top:12px;padding:12px 16px}.bh{display:flex;align-items:center;gap:12px;list-style:none;cursor:pointer;min-height:40px}.bh::-webkit-details-marker{display:none}
.bt{flex:1;min-width:0;display:flex;flex-direction:column}.bt b{font:italic 900 1rem/1.2 var(--display)}.bt small{color:var(--muted);font-size:.8rem;font-weight:600}.bt .on{color:var(--ink);font-weight:800;font-size:.95rem}
.bs{font:800 1.05rem var(--display);white-space:nowrap}
.chev{width:10px;height:10px;flex:none;border-right:2.5px solid var(--ink2);border-bottom:2.5px solid var(--ink2);transform:rotate(45deg) translate(-2px,-2px);transition:transform .25s var(--ease)}
.bill[open] .chev{transform:rotate(-135deg) translate(-2px,-2px)}.bill[open] .bh{margin-bottom:6px}
.o{padding:10px 0;border-top:1px dashed var(--line)}.o.x{opacity:.5}.bl.rm{opacity:.6}.o.x .bl{text-decoration:line-through}.o.mine{background:var(--red-soft);margin:0 -16px;padding:10px 16px;border-radius:12px}
.oh{display:flex;justify-content:space-between;align-items:center;margin-bottom:4px}
.bl,.tr{display:flex;justify-content:space-between;gap:12px;font-size:.92rem;padding:2px 0}.bq{color:var(--red)}
.tot{border-top:2px solid var(--ink);margin-top:6px;padding-top:8px}.big{font:800 1.15rem var(--display);padding-top:4px}
.fine{font-size:.8rem;color:var(--muted);margin:10px 0 0}
.st{font-size:.74rem;font-weight:700;padding:3px 10px;border-radius:8px;background:var(--soft);color:var(--ink)}
.st-pending{background:#EEF2F7;color:#334155}.st-preparing{background:#FFF3E3;color:#9A3412}.st-served{background:#ECF7EF;color:#166534}.st-cancelled{background:var(--soft);color:var(--muted)}
#bar{position:fixed;left:12px;right:12px;bottom:max(12px,env(safe-area-inset-bottom));z-index:20;max-width:560px;margin:0 auto;background:#fff;border:1px solid var(--line);border-radius:22px;padding:8px 8px 8px 20px;display:flex;align-items:center;justify-content:space-between;gap:12px;box-shadow:0 18px 44px rgba(20,20,23,.18);animation:up .4s var(--ease)}
#bar small{display:block;color:var(--muted);font-size:.78rem}#bar b{font:italic 900 1.15rem var(--display);font-variant-numeric:tabular-nums}
#scrim{position:fixed;inset:0;background:rgba(20,20,23,.45);z-index:30;animation:fade .2s ease-out}
.sheet{position:fixed;left:0;right:0;bottom:0;z-index:31;max-width:640px;margin:0 auto;background:#fff;border-radius:28px 28px 0 0;padding:10px 18px max(22px,env(safe-area-inset-bottom));max-height:86vh;max-height:86dvh;display:flex;flex-direction:column;box-shadow:0 -14px 44px rgba(20,20,23,.25);animation:up .35s var(--ease)}
.grab{width:42px;height:5px;border-radius:3px;background:var(--line);margin:0 auto 10px}
.grab,.sh{flex:none}.sh{display:flex;justify-content:space-between;align-items:center}.sh h2{margin:0;font:italic 900 1.35rem var(--display)}
.close{width:38px;height:38px;border-radius:12px;border:0;background:var(--soft);font-size:1.25rem;cursor:pointer;color:var(--ink)}
#lines{list-style:none;padding:0 18px;margin:12px -18px 0;flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain}
.sf{flex:none;position:relative;margin:0 -18px;padding:0 18px;background:#fff;box-shadow:0 -10px 18px -12px rgba(20,20,23,.22)}.sf .fine{margin:0 0 10px}
@media(max-height:480px){.sf .fine{display:none}}
#lines li{padding:12px 0;border-bottom:1px solid var(--line)}
.ln{display:flex;justify-content:space-between;align-items:center;gap:10px}.ln b{font-weight:700}
#lines input{width:100%;margin-top:8px;padding:11px 14px;border:1px solid transparent;border-radius:12px;font:inherit;font-size:.9rem;background:var(--soft);outline:none;transition:border-color .2s,background .2s}
#lines input:focus{border-color:var(--red);background:#fff}
.stot{display:flex;justify-content:space-between;font:italic 900 1.2rem var(--display);padding:12px 0 6px}
#err{color:var(--red);font-weight:600;margin:0 0 8px}#err:empty{display:none}#send[hidden]{display:none}.ask{border-top:1px solid var(--line);padding-top:12px}.ask b{font:800 1.1rem var(--display);outline:none}.ask p{margin:4px 0 12px;color:var(--ink2)}.ask .btn{width:100%;padding:15px;margin:0 0 8px}#send{width:100%;padding:16px;font-size:1.05rem}
body.lock{overflow:hidden}
@keyframes up{from{transform:translateY(40px);opacity:0}}
@keyframes fade{from{opacity:0}}
@keyframes pop{from{transform:scale(.4)}}
@media(prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}`;

const ICON_CART = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6h15l-1.6 8.2a2 2 0 0 1-2 1.6H9.2a2 2 0 0 1-2-1.6L5 3H2"/><circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/></svg>`;
const ICON_SEARCH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`;
/** The hero's line drawing: a steaming bowl, set large and tilted like the product in a sports ad. */
const HERO_ART = `<svg class="art" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 34h48a24 24 0 0 1-48 0z"/><path d="M14 34a18 18 0 0 0 36 0" opacity=".45"/><path d="M24 26c0-4 4-4 4-9M32 26c0-4 4-4 4-9M40 26c0-4 4-4 4-9"/><path d="M22 58h20"/></svg>`;

/** Shop name as a two-tone wordmark: last word in red, like a brand lockup. One-word names stay ink. */
function wordmark(name: string): string {
  const words = name.trim().split(/\s+/);
  if (words.length < 2) return esc(name);
  const last = words.pop() as string;
  return `${esc(words.join(" "))} <i>${esc(last)}</i>`;
}

/** In the cart, shown by cartScript only while it holds both a drink and a dish. "Together" is how it always was. */
const DRINKS_CHOICE = `<fieldset id="when" hidden><legend>When do you want the food?</legend><label><input type="radio" name="when" value="" checked><span><b>Everything together</b></span></label><label><input type="radio" name="when" value="later"><span><b>Drinks first, food later</b><small>You tell us when to start the food.</small></span></label></fieldset>`;
const CHOICE_CSS = `#when{border:0;margin:0;padding:12px 0 0;display:grid;grid-template-columns:1fr 1fr;gap:8px}#when legend{font-weight:700;padding:0;margin-bottom:8px;float:left;grid-column:1/-1}#when label{display:flex;gap:8px;align-items:flex-start;border:1.5px solid var(--line);border-radius:14px;padding:10px 12px;cursor:pointer;min-height:48px}#when label:has(:checked){border-color:var(--red);background:var(--red-soft)}#when input{accent-color:var(--red);width:18px;height:18px;margin:2px 0 0;flex:none}#when b{font-size:.92rem;line-height:1.25;display:block}#when small{display:block;color:var(--ink2);font-size:.78rem;margin-top:2px;line-height:1.3}`;

export function renderMenu(a: {
  shop: Shop;
  table: Pick<Table, "label">;
  items: MenuItem[];
  bill: SessionView | null;
  nonce: string;
  /** Sink tier: the ref of the order just forwarded (validated by the caller). */
  sent?: string;
  /** Item ids served most often lately (full tier only); they get a "Best seller" badge. */
  best?: string[];
  /** Item ids added recently to an established menu; they get a "New" badge. */
  fresh?: string[];
  /** The owner's logo and cover photo, if uploaded. */
  branding?: { logo: string | null; cover: string | null };
  /** This phone's own food that waits for the guest to ask for it (D-41). */
  foodWaiting?: SessionView["orders"];
  /** The pickup menu (D-33): its own words, name box and script; `top` replaces the table's bill. */
  pickup?: { title: string; heading: string; sub: string; top: string; form: string; script: string };
}): { title: string; css: string; body: string } {
  const { shop, table, pickup: p } = a;
  // The owner's own photo first, then a bundled stock photo matched by name, else none (a tile).
  const photoOf = (it: MenuItem) => imageUrl(shop.slug, it.photo_id, 400) ?? dishPhoto(it.name);
  const logo = a.branding?.logo ?? null;
  const cover = a.branding?.cover ?? null;
  const canOrder = shop.tier !== "menu_only";
  // The first photos on screen are asked for at once; the rest wait until they are nearly in view.
  const EAGER = 4;
  const best = new Set(a.best ?? []);
  const fresh = new Set(a.fresh ?? []);
  const cats = new Map<string, MenuItem[]>();
  for (const it of a.items) {
    const list = cats.get(it.category) ?? [];
    list.push(it);
    cats.set(it.category, list);
  }

  const entries = [...cats.entries()];
  // Drinks first (D-41): asked only where the shop has it on and the menu has both.
  const choice = shop.drinks_first && shop.tier === "full" && !p && a.items.some((i) => isDrinkSection(i.category)) && a.items.some((i) => !isDrinkSection(i.category));
  const sections = entries
    .map(([cat, items], ci) => {
      const drinks = isDrinkSection(cat);
      // Dishes that differ only by size share one card, with a row and a button for each size.
      const dishes = groupSizes(items);
      const add = (it: MenuItem) =>
        !it.available
          ? `<span class="tag">Sold out</span>`
          : canOrder
            ? `<div class="qty"><button type="button" data-d="-1" aria-label="Remove one ${esc(it.name)}">&minus;</button><span class="q" aria-live="polite">0</span><button type="button" data-d="1" aria-label="Add one ${esc(it.name)}">+</button></div>`
            : "";
      const ids = (it: MenuItem) => (it.available && canOrder ? ` data-id="${esc(it.id)}" data-name="${esc(it.name)}" data-p="${it.price.mul(100).toFixed(0)}"${choice ? ` data-k="${drinks ? "d" : "f"}"` : ""}` : "");
      const cards = dishes
        .map((d, ii) => {
          const it = d.items[0]!;
          const sizes = d.items.length > 1;
          const dz = it.name_dzongkha ? `<span class="dz" lang="dz">${esc(it.name_dzongkha)}</span>` : "";
          const badge = d.items.some((i) => best.has(i.id)) ? `<span class="bdg best">Best seller</span>` : d.items.some((i) => fresh.has(i.id)) ? `<span class="bdg">New</span>` : "";
          const veg = `<span class="veg${it.is_veg ? "" : " nv"}" aria-hidden="true"></span>${it.is_veg ? "Veg" : "Non-veg"}`;
          const photo = d.items.map(photoOf).find(Boolean);
          const tile = photo
            ? `<div class="tile ph"${photoColor(photo) ? ` style="background:${photoColor(photo)}"` : ""}><img src="${photo}" alt="" width="400" height="300"${ci === 0 && ii < EAGER ? ` fetchpriority="high"` : ` loading="lazy"`} decoding="async"></div>`
            : "";
          const desc = it.description ? `<p class="ds">${esc(it.description)}</p>` : "";
          // "drinks" is added so a guest who types it finds every beer, tea and juice.
          const search = esc(`${d.items.map((i) => i.name).join(" ")} ${it.name_dzongkha ?? ""} ${cat}${drinks ? " drinks" : ""} ${it.description ?? ""}`.toLowerCase());
          const attrs = `data-s="${search}" data-v="${it.is_veg ? "1" : "0"}"`;
          const so = d.items.every((i) => !i.available) ? " so" : "";
          if (sizes) {
            const prices = d.items.map((i) => i.price).sort((x, y) => x.cmp(y));
            const range = `${formatNu(prices[0]!)} to ${formatNu(prices[prices.length - 1]!)}`;
            const rows = d.items.map((i, k) => `<div class="vr"${ids(i)}><span class="vl"><span class="vn">${esc(d.sizes[k]!)}</span><span class="vp">${esc(formatNu(i.price))}</span></span>${add(i)}</div>`).join("");
            return `<article class="it grp${so}" ${attrs}>${tile}<div class="tx"><div class="nm">${esc(d.name)}${badge}${dz}</div>${desc}<span class="sub">${veg}</span><span class="pr" hidden>${esc(range)}</span>${rows}</div></article>`;
          }
          const price = `<span class="pr">${esc(formatNu(it.price))}</span>`;
          // No photo: a slim row instead of an empty tile.
          if (!photo) return `<article class="it row${so}"${ids(it)} ${attrs}><div class="tx"><div class="nm">${esc(it.name)}${badge}${dz}</div>${desc}<span class="sub">${price}${veg}</span></div>${add(it)}</article>`;
          return `<article class="it${so}"${ids(it)} ${attrs}>${tile}${badge}<div class="nm">${esc(it.name)}${dz}</div>${desc}<span class="sub">${veg}</span>
<div class="ft">${price}${add(it)}</div></article>`;
        })
        .join("");
      const n = dishes.length;
      const unit = drinks ? "drink" : "dish";
      return `<section class="cat" id="c${ci}"><div class="ch"><h2>${esc(cat)}</h2><span>${n} ${n === 1 ? unit : drinks ? "drinks" : "dishes"}</span></div><div class="grid">${cards}</div></section>`;
    })
    .join("");
  const picker = renderPicker(
    entries.map(([cat, items]) => {
      const pic = items.find((i) => i.photo_id) ?? items.find((i) => dishPhoto(i.name));
      return { name: cat, drinks: isDrinkSection(cat), photo: pic ? (imageUrl(shop.slug, pic.photo_id, 160) ?? dishPhoto(pic.name)) : null, icon: catIcon(cat) };
    }),
  );
  const catNav =
    entries.length > 1
      ? `<nav class="tabs" aria-label="Menu sections">${picker.button}<div class="tabs-in">${entries.map(([cat], ci) => `<a class="tab${ci === 0 ? " on" : ""}" href="#c${ci}"><span class="ti">${catIcon(cat)}</span>${esc(cat)}</a>`).join("")}</div></nav>`
      : "";
  const hasVeg = a.items.some((i) => i.is_veg) && a.items.some((i) => !i.is_veg);
  const vegToggle = canOrder && hasVeg ? `<button type="button" class="vegt" id="vegt" aria-pressed="false"><span class="veg" aria-hidden="true"></span>Veg only</button>` : "";

  const hasPhoto = a.items.some((i) => photoOf(i));
  const note = gstNote(shop);
  const sentBanner = a.sent
    ? `<section class="card sent" role="status"><h2>Order ${esc(a.sent)} sent to the counter</h2><p class="muted">The staff will confirm it at your table. Pay at the counter as usual.</p></section>`
    : "";
  const ordering = canOrder
    ? `<div id="scrim" hidden></div><section id="review" class="sheet" hidden role="dialog" aria-modal="true" aria-labelledby="rv-h">
<div class="grab"></div><div class="sh"><h2 id="rv-h">Your order</h2><button type="button" class="close" id="close" aria-label="Close">&times;</button></div>
<ul id="lines"></ul><div class="sf">${choice ? DRINKS_CHOICE : ""}<div class="stot"><span>Total</span><span id="sheet-t"></span></div><p id="err" role="alert"></p>
${p ? p.form : shop.tier === "sink" ? `<p class="fine">Your order goes to the counter staff as a message.</p>` : `<p class="fine">You pay at the end. Your order appears on this page as the kitchen works on it.</p>`}<button id="send" class="btn" type="button">Send order to kitchen</button></div></section>
<div id="bar" hidden><div><small id="bar-n"></small><b id="bar-t"></b></div><button id="go" class="btn" type="button">View order</button></div>
<script nonce="${a.nonce}">${p ? p.script : CART_SCRIPT}</script>`
    : "";
  const searchBox = canOrder
    ? `<div class="srow"><label class="search">${ICON_SEARCH}<input id="q" type="search" placeholder="Search the menu" autocomplete="off" aria-label="Search the menu"></label>${vegToggle}</div>`
    : "";
  const cartBtn = canOrder
    ? `<button type="button" class="cartb" id="cartb" aria-label="View your order">${ICON_CART}<span class="badge" id="cart-n" hidden>0</span></button>`
    : "";
  const heroSub = !canOrder
    ? "Browse the menu. Please order with the staff."
    : shop.tier === "sink"
      ? "Pick your dishes and send them to the counter. Pay at the counter."
      : "Pick dishes, send them to the kitchen, pay at the end.";
  // The banner photo: a best seller with a photo if there is one, else the first dish that has one.
  // With a cover photo, it fills the banner instead.
  const heroPhoto = cover ? null : [...a.items.filter((i) => best.has(i.id)), ...a.items].map(photoOf).find(Boolean);
  const heroArt = cover
    ? `<img class="hero-cover" src="${cover}?w=800" alt="" width="800" height="400" fetchpriority="high">`
    : heroPhoto
      ? `<img class="hero-ph" src="${heroPhoto}" alt="" width="400" height="300">`
      : HERO_ART;
  const hero = `<section class="hero${cover ? " has-cover" : heroPhoto ? " has-ph" : ""}">${heroArt}<h1 class="hl">${p ? p.heading : `Welcome to <em>Table ${esc(table.label)}</em>`}</h1><p class="hs">${esc(p ? p.sub : heroSub)}</p></section>`;
  const brand = logo ? `<span class="brand"><img class="logo" src="${logo}" alt="" width="40" height="40"><span class="wm">${wordmark(shop.name)}</span></span>` : `<span class="wm">${wordmark(shop.name)}</span>`;
  const body = `<header class="top"><div class="in">${brand}${cartBtn}</div></header>
<main>${searchBox}${hero}${note ? `<p class="meta">${esc(note)}</p>` : ""}
${sentBanner}${(a.foodWaiting ?? []).map(foodCard).join("")}${p ? p.top : renderBill(a.bill, shop, undefined, { folded: true })}
${picker.html}${catNav}
${sections ? `<div class="book" id="book">${sections}</div>${entries.length > 1 ? `<p id="pg-live" class="sr" aria-live="polite"></p>` : ""}` : `<p class="empty">The menu is being updated. Please ask the staff.</p>`}
<p id="none" hidden>No dishes match. Try another word.</p>
${a.items.some((i) => !i.photo_id && dishPhoto(i.name)) ? `<p class="credit"><a href="/credits">Photo credits</a></p>` : ""}
</main>
${ordering}${entries.length > 1 ? `\n<script nonce="${a.nonce}">${BOOK_SCRIPT}</script>` : ""}${hasPhoto ? `\n<script nonce="${a.nonce}">${PHOTO_SCRIPT}</script>` : ""}`;

  return { title: p ? p.title : `${shop.name}, Table ${table.label}`, css: MENU_CSS + FOOD_CSS + (choice ? CHOICE_CSS : "") + BOOK_CSS + PICKER_CSS + (hasPhoto ? PHOTO_CSS : ""), body };
}

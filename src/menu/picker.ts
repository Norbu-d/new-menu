import { esc } from "../lib/html.js";

export type PickerSection = { name: string; drinks: boolean; photo: string | null; icon: string };

/** Fewer sections than this fit in the tab bar or nearly so, and need no picker. */
const MIN = 5;
/** From here on, a menu with both food and drinks is split in two, so each side fits on a phone. */
const SPLIT = 9;

const GRID = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="2.2"/><rect x="13" y="3" width="8" height="8" rx="2.2"/><rect x="3" y="13" width="8" height="8" rx="2.2"/><rect x="13" y="13" width="8" height="8" rx="2.2"/></svg>`;

/**
 * Every section of the menu as a small picture with its name (D-42), so a guest sees what there is
 * and reaches it with one tap instead of swiping past the rest. It sits above the first page;
 * bookScript.ts also opens it as a sheet from `button`, which stays in the tab bar. Without
 * JavaScript the pictures are plain links down the page, and the button and the two sides are not shown.
 */
export function renderPicker(sections: PickerSection[]): { html: string; button: string } {
  if (sections.length < MIN) return { html: "", button: "" };
  const split = sections.length >= SPLIT && sections.some((s) => s.drinks) && sections.some((s) => !s.drinks);
  const tiles = sections
    .map((s, i) => `<a class="ix" href="#c${i}" data-g="${s.drinks ? "d" : "f"}"><span class="ixp">${s.photo ? `<img src="${s.photo}" alt="" width="64" height="64" loading="lazy" decoding="async">` : s.icon}</span><span class="ixn">${esc(s.name)}</span></a>`)
    .join("");
  const sides = split ? `<div class="ixs" role="group" aria-label="Food or drinks"><button type="button" data-g="f" aria-pressed="false">Food</button><button type="button" data-g="d" aria-pressed="false">Drinks</button></div>` : "";
  return {
    html: `<div class="ixb"><section class="idx" id="idx" aria-labelledby="idx-h"><div class="ixh"><h2 id="idx-h">What would you like?</h2><button type="button" class="close" aria-label="Close">&times;</button></div>${sides}<div class="ixg">${tiles}</div></section></div>
`,
    button: `<button type="button" class="all" id="all" hidden aria-haspopup="dialog">${GRID}Sections</button>`,
  };
}

export const PICKER_CSS = `
.ixb{margin-top:18px}
.ixh{display:flex;align-items:center;justify-content:space-between;min-height:30px}.ixh h2{margin:0;font:italic 900 1.25rem/1.2 var(--display);letter-spacing:-.015em}.ixh .close{display:none}
.ixs{display:flex;gap:4px;margin-top:10px;padding:4px;border-radius:16px;background:var(--soft)}
.ixs button{flex:1;min-height:44px;border:0;border-radius:12px;background:transparent;color:var(--ink2);font:800 1rem var(--display);cursor:pointer;transition:background .2s,color .2s}
.ixs button[aria-pressed="true"]{background:var(--ink);color:#fff;box-shadow:0 6px 14px rgba(20,20,23,.2)}.ixs button:disabled{opacity:.4}
.ixg{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px 6px;margin-top:14px}
@media(min-width:620px){.ixg{grid-template-columns:repeat(8,minmax(0,1fr))}}
.ix{display:flex;flex-direction:column;align-items:center;gap:5px;min-width:0;color:var(--ink);text-decoration:none;text-align:center}
.ixp{width:64px;height:64px;border-radius:50%;overflow:hidden;background:var(--soft);color:var(--ink2);display:grid;place-items:center;transition:transform .15s var(--ease)}
.ixp img{width:100%;height:100%;object-fit:cover;display:block}.ixp svg{width:28px;height:28px}.ix:active .ixp{transform:scale(.93)}
.ixn{max-width:100%;font-weight:650;font-size:.78rem;line-height:1.2;overflow-wrap:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tabs{display:flex;align-items:center}
.all{flex:none;display:flex;align-items:center;gap:7px;min-height:44px;margin-left:16px;padding:0 14px 0 11px;border:0;border-radius:999px;background:var(--ink);color:#fff;font:700 .9rem var(--display);cursor:pointer}.all svg{width:18px;height:18px}
.all + .tabs-in{padding-left:10px;-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 12px,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(90deg,transparent 0,#000 12px,#000 calc(100% - 28px),transparent)}
.ix-veil{position:fixed;inset:0;background:rgba(20,20,23,.45);z-index:30;animation:fade .2s ease-out}
.idx.up{position:fixed;left:0;right:0;bottom:0;z-index:31;max-width:640px;margin:0 auto;padding:16px 18px max(24px,env(safe-area-inset-bottom));max-height:86vh;max-height:86dvh;overflow-y:auto;overscroll-behavior:contain;background:#fff;border-radius:28px 28px 0 0;box-shadow:0 -14px 44px rgba(20,20,23,.25);animation:up .35s var(--ease)}
.idx.up .close{display:block}.idx.up .ix[aria-current] .ixp{box-shadow:0 0 0 3px #fff,0 0 0 5px var(--red)}.idx.up .ix[aria-current] .ixn{color:var(--red-d)}
`;

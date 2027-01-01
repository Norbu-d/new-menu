import { existsSync, readFileSync, readdirSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { esc, newNonce, sendPage } from "../lib/html.js";

/**
 * Stock photos for common Bhutanese dishes, matched to a menu item by its name. They are bundled
 * with the app and served from our own origin (the menu CSP allows img-src 'self' only, D-12), so a
 * customer's phone never fetches from a third party. Every photo is freely licensed; public/dishes/
 * credits.json records author, licence and source, and /credits shows them (attribution licences
 * require it). Guests get the .webp copy (400x300, about 15 KB, made from the .jpg with sharp); the
 * .jpg is the original, still used by the landing page. A dish with no match is shown as a row without a picture.
 */
const DIR = new URL("../../public/dishes/", import.meta.url);

export type PhotoCredit = { file: string; dish: string; title: string; author: string; license: string; licenseUrl: string; page: string; color?: string };

const credits: PhotoCredit[] = existsSync(new URL("credits.json", DIR))
  ? (JSON.parse(readFileSync(new URL("credits.json", DIR), "utf8")) as PhotoCredit[])
  : [];

/** Most specific first: "cheese momo" must win over "momo". */
const MATCH: [RegExp, string][] = [
  [/fried.*momo|kothey/i, "fried-momo"],
  [/cheese\s*momo/i, "cheese-momo"],
  [/pork\s*momo/i, "pork-momo"],
  [/chicken\s*momo/i, "chicken-momo"],
  [/(beef|meat)\s*momo/i, "beef-momo"],
  [/momo/i, "momo"],
  [/hoent/i, "hoentoe"],
  [/sha\s*phal|phaley/i, "sha-phaley"],
  [/chilli\s*chicken|chicken\s*chilli/i, "chilli-chicken"],
  [/pork\s*rib|\bribs\b/i, "pork-ribs"],
  [/pakora/i, "pakora"],
  [/spring\s*roll/i, "spring-rolls"],
  [/ezay|chilli\s*salsa/i, "ezay"],
  [/nosha|beef\s*with\s*radish/i, "nosha-paa"],
  [/sikam/i, "sikam-paa"],
  [/thukpa/i, "thukpa"],
  [/bathup/i, "bathup"],
  [/\bputa\b|buckwheat\s*noodle/i, "puta"],
  [/chow\s*mein|chowmein/i, "chowmein"],
  [/egg\s*fried\s*rice/i, "egg-fried-rice"],
  [/fried\s*rice/i, "chicken-fried-rice"],
  [/white\s*rice|steamed\s*rice|plain\s*rice/i, "white-rice"],
  [/hogay|cucumber\s*salad/i, "goen-hogay"],
  [/khur-?le|buckwheat\s*pancake/i, "khurle"],
  [/gulab/i, "gulab-jamun"],
  [/kheer/i, "kheer"],
  [/ice\s*cream/i, "ice-cream"],
  [/black\s*tea/i, "black-tea"],
  [/(lemon|ginger).*tea/i, "lemon-tea"],
  [/lime\s*soda|lemon\s*soda/i, "lime-soda"],
  [/lassi/i, "mango-lassi"],
  [/cappuccino|latte|coffee/i, "cappuccino"],
  [/\bcoke\b|cola|pepsi/i, "cola"],
  [/ema\s*dat/i, "ema-datshi"],
  [/kewa\s*dat/i, "kewa-datshi"],
  [/shamu\s*dat/i, "shamu-datshi"],
  [/phaksha|pork\s*paa/i, "phaksha-paa"],
  [/jasha\s*maru|chicken\s*curry/i, "jasha-maru"],
  [/red\s*rice/i, "red-rice"],
  [/suja|butter\s*tea|po\s*cha/i, "suja"],
  [/milk\s*tea|chai/i, "milk-tea"],
];

const available = new Set(credits.map((c) => c.file.replace(/\.jpg$/, "")));

/** URL of the photo for a dish name, or null when there is none. */
export function dishPhoto(name: string): string | null {
  const hit = MATCH.find(([re]) => re.test(name));
  return hit && available.has(hit[1]) ? `/img/dish/${hit[1]}.webp` : null;
}

const colors = new Map(credits.map((c) => [`/img/dish/${c.file.replace(/\.jpg$/, ".webp")}`, c.color]));
/** The photo's average colour, shown in its place until it arrives. */
export const photoColor = (url: string): string | undefined => colors.get(url);

export async function photoRoutes(app: FastifyInstance): Promise<void> {
  // A fixed allow-list read at startup: no path from the request ever reaches the filesystem.
  const files = existsSync(DIR) ? readdirSync(DIR).filter((f) => /^[a-z0-9-]+\.(jpg|webp)$/.test(f)) : [];
  for (const f of files) {
    const body = readFileSync(new URL(f, DIR));
    app.get(`/img/dish/${f}`, async (_req, reply) =>
      reply
        .header("content-type", f.endsWith(".webp") ? "image/webp" : "image/jpeg")
        .header("cache-control", "public, max-age=604800")
        .header("x-content-type-options", "nosniff")
        .send(body),
    );
  }

  app.get("/credits", async (_req, reply) => {
    const rows = credits
      .map(
        (c) =>
          `<li><img src="/img/dish/${esc(c.file.replace(/\.jpg$/, ".webp"))}" alt="" width="72" height="54" loading="lazy"><div><b>${esc(c.dish)}</b><span>${esc(c.author || "Unknown author")}, <a href="${esc(c.licenseUrl || c.page)}" rel="noopener">${esc(c.license)}</a>. <a href="${esc(c.page)}" rel="noopener">Source</a></span></div></li>`,
      )
      .join("");
    return sendPage(reply, {
      title: "Photo credits",
      nonce: newNonce(),
      css: `.cr{max-width:640px;margin:0 auto;padding:28px 18px 60px}.cr h1{font:italic 900 1.8rem var(--display);margin:0 0 6px;letter-spacing:-.02em}
.cr ul{list-style:none;padding:0;margin:18px 0 0}.cr li{display:flex;gap:14px;align-items:center;padding:12px 0;border-bottom:1px solid var(--line)}
.cr img{width:72px;height:54px;object-fit:cover;border-radius:10px;flex:none}.cr li div{display:flex;flex-direction:column;font-size:.85rem;color:var(--muted)}.cr b{color:var(--ink);font-size:.95rem}`,
      body: `<div class="cr"><h1>Photo credits</h1><p class="muted">Dish photos are from Wikimedia Commons, used under the licences shown. They illustrate the dish and may differ from what is served.</p><ul>${rows}</ul></div>`,
    });
  });
}

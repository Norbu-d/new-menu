import type { FastifyInstance } from "fastify";
import type { PickupSettings, Shop } from "@prisma/client";
import { authOf, requireOwner } from "../auth/guard.js";
import { config } from "../config.js";
import { withTenant, type Tx } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { notFound } from "../lib/errors.js";
import { esc } from "../lib/html.js";
import { qrSvg } from "../owner/tables.js";
import { newToken, pickupSettings } from "./orders.js";
import { SettingsBody } from "./schemas.js";

export const menuPath = (shop: Pick<Shop, "slug">, s: Pick<PickupSettings, "token">) => `/p/${encodeURIComponent(shop.slug)}/${encodeURIComponent(s.token)}`;
export const pickupUrl = (shop: Pick<Shop, "slug">, s: Pick<PickupSettings, "token">) => config.PUBLIC_BASE_URL + menuPath(shop, s);
const screenUrl = (shop: Shop, s: PickupSettings) => `${config.PUBLIC_BASE_URL}/p/${encodeURIComponent(shop.slug)}/screen/${encodeURIComponent(s.screen_token)}`;

async function load(tx: Tx, shopId: string) {
  const settings = await pickupSettings(tx, shopId);
  if (!settings?.enabled) throw notFound("Pickup");
  return { settings, shop: await tx.shop.findUniqueOrThrow({ where: { id: shopId } }) };
}
const view = (shop: Shop, s: PickupSettings) => ({ enabled: true, pay_first: s.pay_first, ring_tables: s.ring_tables, url: pickupUrl(shop, s), screen_url: screenUrl(shop, s) });

/** The owner's own choices. Whether the shop has pickup or the table ring is the operator's (D-34). */
export async function pickupOwnerRoutes(app: FastifyInstance): Promise<void> {
  app.get("/owner/pickup", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    return withTenant(shop_id, async (tx) => {
      const s = await pickupSettings(tx, shop_id);
      if (!s?.enabled) return { enabled: false, ...(s?.ring_tables ? { ring_tables: true, screen_url: screenUrl(await tx.shop.findUniqueOrThrow({ where: { id: shop_id } }), s) } : {}) };
      const { shop, settings } = await load(tx, shop_id);
      return view(shop, settings);
    });
  });

  const change = (shop_id: string, data: { pay_first?: boolean; token?: string }) =>
    withTenant(shop_id, async (tx) => {
      const { shop } = await load(tx, shop_id);
      const settings = await tx.pickupSettings.update({ where: { shop_id }, data });
      return view(shop, settings);
    });

  app.patch("/owner/pickup", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    const out = await change(shop_id, SettingsBody.parse(req.body));
    publish(shop_id, { type: "shop.updated" });
    return out;
  });

  app.post("/owner/pickup/new-code", { preHandler: requireOwner }, async (req) => {
    req.log.warn("pickup QR regenerated");
    return change(authOf(req).shop_id, { token: newToken() });
  });

  app.get("/owner/pickup/qr.svg", { preHandler: requireOwner }, async (req, reply) => {
    const { shop_id } = authOf(req);
    const { shop, settings } = await withTenant(shop_id, (tx) => load(tx, shop_id));
    return reply.header("content-type", "image/svg+xml").header("cache-control", "no-store").send(await qrSvg(pickupUrl(shop, settings)));
  });

  /** One A4 page for the counter or the wall. */
  app.get("/owner/pickup/poster", { preHandler: requireOwner }, async (req, reply) => {
    const { shop_id } = authOf(req);
    const { shop, settings } = await withTenant(shop_id, (tx) => load(tx, shop_id));
    const url = pickupUrl(shop, settings);
    const steps = ["Scan and choose", "Type your name", settings.pay_first ? "Pay at the counter" : "Wait anywhere nearby", "Collect when your phone rings"];
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Pickup QR · ${esc(shop.name)}</title><style>
@page{size:A4;margin:12mm}body{font-family:system-ui,sans-serif;margin:0;color:#1d1b16;background:#fff;text-align:center}
.p{border:4mm solid #c8501c;border-radius:10mm;padding:12mm;min-height:240mm;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:space-between}
h1{font-size:34pt;margin:0}h2{font-size:46pt;font-weight:900;margin:0;line-height:1.05}svg{width:105mm;height:105mm;display:block}
ol{list-style-position:inside;padding:0;margin:0;font-size:18pt;font-weight:600;line-height:1.6}.u{font:9pt ui-monospace,Consolas,monospace;color:#555}</style></head>
<body><div class="p"><h1>${esc(shop.name)}</h1><h2>Order here,<br>pick up at the counter</h2>${await qrSvg(url)}<ol>${steps.map((s) => `<li>${s}</li>`).join("")}</ol>
<div class="u">${esc(url.replace(/^https?:\/\//, ""))}<br>Menu only, not a payment code</div></div></body></html>`;
    return reply.header("content-type", "text/html; charset=utf-8").header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'").header("cache-control", "no-store").send(html);
  });
}

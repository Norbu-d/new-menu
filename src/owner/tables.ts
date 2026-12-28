import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { Prisma, type Shop, type Table } from "@prisma/client";
import QRCode from "qrcode";
import { authOf, requireOwner } from "../auth/guard.js";
import { config } from "../config.js";
import { withTenant } from "../db/tenant.js";
import { conflict, notFound } from "../lib/errors.js";
import { esc } from "../lib/html.js";
import { IdParams, TableCreate, TableUpdate } from "./schemas.js";

/**
 * Tables and their QR codes. Regenerating replaces the token and bumps token_version, so a stolen or
 * photographed old QR stops working at once (customers scanning it get "no longer in use").
 */
const newToken = () => randomBytes(12).toString("base64url"); // 16 chars, 96 bits: short QR, unguessable
export const tableUrl = (shop: Pick<Shop, "slug">, t: Pick<Table, "token">) =>
  `${config.PUBLIC_BASE_URL}/m/${encodeURIComponent(shop.slug)}/t/${encodeURIComponent(t.token)}`;
/** What the QR encodes: the short link (/q/<token>), so the code stays sparse and scans when worn. */
export const shortUrl = (t: Pick<Table, "token">) => `${config.PUBLIC_BASE_URL}/q/${encodeURIComponent(t.token)}`;
/** Level Q tolerates ~25% damage: food stains, scratches, a corner of the sticker gone. */
export const qrSvg = (url: string) => QRCode.toString(url, { type: "svg", errorCorrectionLevel: "Q", margin: 4, color: { dark: "#1d1b16", light: "#ffffff" } });

/**
 * Dzongkha word for "MENU" printed above every QR. Left empty on purpose: it must come from a native
 * speaker, not a guess (same rule as menu item names). When empty, only the English line prints.
 */
export const QR_LABEL_DZONGKHA = "";
/** T2 before T10: numbers inside a label sort as numbers. */
const labelOrder = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
export const byLabel = (a: { label: string }, b: { label: string }) => labelOrder.compare(a.label, b.label);
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

export async function ownerTableRoutes(app: FastifyInstance): Promise<void> {
  app.get("/owner/tables", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    return withTenant(shop_id, async (tx) => {
      const shop = await tx.shop.findUniqueOrThrow({ where: { id: shop_id } });
      const tables = (await tx.table.findMany({ where: { is_counter: false } })).sort(byLabel);
      return {
        tables: tables.map((t) => ({ id: t.id, label: t.label, active: t.active, token_version: t.token_version, url: tableUrl(shop, t), short_url: shortUrl(t) })),
      };
    });
  });

  app.post("/owner/tables", { preHandler: requireOwner }, async (req, reply) => {
    const { shop_id } = authOf(req);
    const { label } = TableCreate.parse(req.body);
    try {
      const t = await withTenant(shop_id, (tx) => tx.table.create({ data: { shop_id, label, token: newToken() } }));
      return reply.status(201).send({ table: { id: t.id, label: t.label, active: t.active, token_version: t.token_version } });
    } catch (e) {
      if (isUnique(e)) throw conflict("A table with that label already exists");
      throw e;
    }
  });

  app.patch("/owner/tables/:id", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    const { id } = IdParams.parse(req.params);
    const b = TableUpdate.parse(req.body);
    try {
      const t = await withTenant(shop_id, async (tx) => ((await tx.table.updateMany({ where: { id, is_counter: false }, data: b })).count ? tx.table.findUnique({ where: { id } }) : null));
      if (!t) throw notFound("Table");
      return { table: { id: t.id, label: t.label, active: t.active, token_version: t.token_version } };
    } catch (e) {
      if (isUnique(e)) throw conflict("A table with that label already exists");
      throw e;
    }
  });

  app.post("/owner/tables/:id/regenerate", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    const { id } = IdParams.parse(req.params);
    const res = await withTenant(shop_id, async (tx) => {
      const t = await tx.table.findUnique({ where: { id, is_counter: false } });
      if (!t) return null;
      const updated = await tx.table.update({ where: { id }, data: { token: newToken(), token_version: { increment: 1 } } });
      return { t: updated, shop: await tx.shop.findUniqueOrThrow({ where: { id: shop_id } }) };
    });
    if (!res) throw notFound("Table");
    req.log.warn({ table_id: id, token_version: res.t.token_version }, "table QR regenerated");
    return { table: { id, label: res.t.label, token_version: res.t.token_version, url: tableUrl(res.shop, res.t), short_url: shortUrl(res.t) } };
  });

  app.get("/owner/tables/:id/qr.svg", { preHandler: requireOwner }, async (req, reply) => {
    const { shop_id } = authOf(req);
    const { id } = IdParams.parse(req.params);
    const url = await withTenant(shop_id, async (tx) => {
      const t = await tx.table.findUnique({ where: { id, is_counter: false } });
      return t ? shortUrl(t) : null;
    });
    if (!url) throw notFound("Table");
    return reply.header("content-type", "image/svg+xml").header("cache-control", "no-store").send(await qrSvg(url));
  });

  /**
   * Printable A4 sheet, 6 cards per page. Each card: "MENU" (Dzongkha + English), the QR at 45 mm
   * (well above the 3 cm minimum), the table number in large digits, the short URL printed as a fallback,
   * and an orange frame + "not a payment code" line so nobody mistakes it for a Bhutan QR payment code.
   * Print on sticker paper, then laminate or use acrylic stands: bare paper stops scanning in weeks.
   */
  app.get("/owner/tables/qr-sheet", { preHandler: requireOwner }, async (req, reply) => {
    const { shop_id } = authOf(req);
    const { shop, tables } = await withTenant(shop_id, async (tx) => ({
      shop: await tx.shop.findUniqueOrThrow({ where: { id: shop_id } }),
      tables: (await tx.table.findMany({ where: { active: true } })).sort(byLabel),
    }));
    const cards = await Promise.all(
      tables.map(async (t) => {
        const url = shortUrl(t);
        const dz = QR_LABEL_DZONGKHA ? `<div class="dz" lang="dz">${esc(QR_LABEL_DZONGKHA)}</div>` : "";
        return `<div class="q"><div class="hd">${dz}<div class="en">MENU</div><div class="sub">Scan to see the menu and order</div></div>
<div class="code">${await qrSvg(url)}</div><div class="tn">${esc(t.label)}</div><div class="url">${esc(url.replace(/^https?:\/\//, ""))}</div>
<div class="np">${esc(shop.name)} · Menu only, not a payment code</div></div>`;
      }),
    );
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>QR codes · ${esc(shop.name)}</title><style>
@page{size:A4;margin:10mm}body{font-family:system-ui,sans-serif;margin:0;color:#1d1b16}h1{font-size:14px;text-align:center}
.g{display:grid;grid-template-columns:repeat(2,1fr);gap:8mm}
.q{border:3mm solid #c8501c;border-radius:6mm;padding:4mm;text-align:center;break-inside:avoid;height:88mm;display:flex;flex-direction:column;align-items:center;justify-content:space-between}
.hd .en{font-size:22pt;font-weight:800;letter-spacing:.2em}.hd .dz{font-size:18pt}.hd .sub{font-size:9pt;color:#555}
.code svg{width:45mm;height:45mm;display:block}.tn{font-size:28pt;font-weight:800;line-height:1}
.url{font:10pt ui-monospace,Menlo,Consolas,monospace}.np{font-size:8pt;color:#555}
@media print{h1{display:none}}</style></head><body><h1>${esc(shop.name)}: print on sticker paper, laminate, cut along the orange frames</h1>
<div class="g">${cards.join("")}</div></body></html>`;
    return reply
      .header("content-type", "text/html; charset=utf-8")
      .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:")
      .header("cache-control", "no-store")
      .send(html);
  });
}

import type { FastifyInstance, FastifyRequest } from "fastify";
import sharp from "sharp";
import { z } from "zod";
import type { ImageKind } from "@prisma/client";
import { authOf, requireOwner } from "../auth/guard.js";
import { withTenant, type Tx } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { badRequest, notFound } from "../lib/errors.js";
import { findShopBySlug } from "../menu/context.js";

/**
 * Owner photos: the shop's logo, a cover photo, and a photo per dish (D-26).
 *
 * The uploaded file is never stored or served as sent. It is decoded, turned upright, resized and
 * written out again as WebP, which also drops all metadata (phones put GPS location in photos). So
 * a crafted file cannot reach a customer's phone, and every stored image is small: a dish photo is
 * usually 30 to 60 KB. Images live in Postgres with the rest of the shop's data (same tenant
 * isolation, same backups) and are served from our own origin, as the menu's CSP requires.
 */
const MAX_UPLOAD = 12 * 1024 * 1024;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/heic", "image/heif"];
const READABLE = new Set(["jpeg", "png", "webp", "gif", "avif", "heif"]);
const PIXELS = 60_000_000; // refuse decompression bombs before decoding

const SPEC: Record<ImageKind, { width: number; height: number; fit: "cover" | "inside"; quality: number }> = {
  dish: { width: 720, height: 540, fit: "cover", quality: 72 },
  cover: { width: 1280, height: 640, fit: "cover", quality: 70 },
  logo: { width: 320, height: 320, fit: "inside", quality: 85 },
};

// A small server: one image at a time, and no decoded-image cache held in memory.
sharp.concurrency(1);
sharp.cache(false);

const UNREADABLE = "We could not read that picture. Use a JPG, PNG or WebP photo (on an iPhone, choose a photo from Photos, not a file).";

export async function toStoredImage(input: Buffer, kind: ImageKind): Promise<{ bytes: Uint8Array<ArrayBuffer>; width: number; height: number }> {
  let meta: sharp.Metadata;
  try {
    meta = await sharp(input, { limitInputPixels: PIXELS }).metadata();
  } catch {
    throw badRequest(UNREADABLE);
  }
  if (!meta.format || !READABLE.has(meta.format) || !meta.width || !meta.height) throw badRequest(UNREADABLE);
  const s = SPEC[kind];
  // Cropped kinds always come out in their own shape (4:3 dish, 2:1 cover). A photo smaller than the
  // target is cropped to that shape at its own size, never blown up and never cropped the wrong way.
  const w0 = meta.autoOrient?.width ?? meta.width;
  const h0 = meta.autoOrient?.height ?? meta.height;
  const box =
    s.fit === "cover"
      ? (() => { const w = Math.max(1, Math.min(s.width, w0, Math.floor((h0 * s.width) / s.height))); return { width: w, height: Math.max(1, Math.round((w * s.height) / s.width)) }; })()
      : { width: s.width, height: s.height };
  try {
    const { data, info } = await sharp(input, { limitInputPixels: PIXELS, animated: false })
      .rotate()
      .resize({ ...box, fit: s.fit, ...(s.fit === "cover" ? { position: sharp.strategy.attention } : { withoutEnlargement: true }) })
      .webp({ quality: s.quality, effort: 4 })
      .toBuffer({ resolveWithObject: true });
    return { bytes: new Uint8Array(data), width: info.width, height: info.height };
  } catch {
    throw badRequest(UNREADABLE);
  }
}

/** Widths the menu asks for: a dish card, a cover across a phone, and a round section picture. Any other `w` gets the full photo. */
const SMALL: Record<string, number> = { "160": 160, "400": 400, "800": 800 };
export const imageUrl = (slug: string, id: string | null | undefined, w?: 160 | 400 | 800): string | null => (id ? `/m/${slug}/img/${id}${w ? `?w=${w}` : ""}` : null);

/** The last small copies made, a few MB at most. A photo's id never changes content, so no expiry. */
const smallCopies = new Map<string, Buffer>();
const SMALL_KEPT = 200;

async function smallCopy(key: string, bytes: Uint8Array, width: number): Promise<Buffer> {
  const out = await sharp(bytes).resize({ width, withoutEnlargement: true }).webp({ quality: 64, effort: 4 }).toBuffer();
  if (smallCopies.size >= SMALL_KEPT) smallCopies.delete(smallCopies.keys().next().value as string);
  smallCopies.set(key, out);
  return out;
}

function bodyOf(req: FastifyRequest): Buffer {
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw badRequest("Send the photo itself as the request body (an image file).");
  return req.body;
}

const ItemParams = z.object({ id: z.string().uuid() });
const ImgParams = z.object({ slug: z.string().min(1).max(80), id: z.string().uuid() });
const BRAND: ImageKind[] = ["logo", "cover"];

export async function imageRoutes(app: FastifyInstance): Promise<void> {
  // Scoped to this plugin: only these routes accept a raw image body.
  app.addContentTypeParser(IMAGE_TYPES, { parseAs: "buffer", bodyLimit: MAX_UPLOAD }, (_req, body, done) => done(null, body));

  /** The owner's photo for one dish. Replacing it deletes the old one. */
  app.put("/owner/menu/:id/photo", { preHandler: requireOwner, bodyLimit: MAX_UPLOAD }, async (req) => {
    const { shop_id } = authOf(req);
    const { id } = ItemParams.parse(req.params);
    const img = await toStoredImage(bodyOf(req), "dish"); // CPU work before the transaction opens
    const item = await withTenant(shop_id, async (tx) => {
      const it = await tx.menuItem.findFirst({ where: { id, deleted_at: null }, select: { photo_id: true } });
      if (!it) throw notFound("Menu item");
      const made = await tx.image.create({ data: { shop_id, kind: "dish", ...img }, select: { id: true } });
      const updated = await tx.menuItem.update({ where: { id }, data: { photo_id: made.id } });
      if (it.photo_id) await tx.image.delete({ where: { id: it.photo_id } });
      return updated;
    });
    publish(shop_id, { type: "menu.updated", item_id: id });
    return { item };
  });

  /** Back to the stock photo (or the coloured tile). */
  app.delete("/owner/menu/:id/photo", { preHandler: requireOwner }, async (req, reply) => {
    const { shop_id } = authOf(req);
    const { id } = ItemParams.parse(req.params);
    await withTenant(shop_id, async (tx) => {
      const it = await tx.menuItem.findFirst({ where: { id, deleted_at: null }, select: { photo_id: true } });
      if (!it) throw notFound("Menu item");
      if (!it.photo_id) return;
      await tx.menuItem.update({ where: { id }, data: { photo_id: null } });
      await tx.image.delete({ where: { id: it.photo_id } });
    });
    publish(shop_id, { type: "menu.updated", item_id: id });
    return reply.status(204).send();
  });

  for (const kind of BRAND) {
    /** The shop's logo or cover photo; at most one of each, so a new one replaces the old. */
    app.put(`/owner/shop/${kind}`, { preHandler: requireOwner, bodyLimit: MAX_UPLOAD }, async (req) => {
      const { shop_id } = authOf(req);
      const img = await toStoredImage(bodyOf(req), kind);
      const out = await withTenant(shop_id, async (tx) => {
        await tx.image.deleteMany({ where: { kind } });
        const made = await tx.image.create({ data: { shop_id, kind, ...img }, select: { id: true } });
        const shop = await tx.shop.findUniqueOrThrow({ where: { id: shop_id }, select: { slug: true } });
        return imageUrl(shop.slug, made.id);
      });
      return { [kind]: out };
    });

    app.delete(`/owner/shop/${kind}`, { preHandler: requireOwner }, async (req, reply) => {
      const { shop_id } = authOf(req);
      await withTenant(shop_id, (tx) => tx.image.deleteMany({ where: { kind } }));
      return reply.status(204).send();
    });
  }

  /** Public: what a customer's phone loads. A new upload is a new id, so it may be cached forever. */
  app.get("/m/:slug/img/:id", async (req, reply) => {
    const p = ImgParams.safeParse(req.params);
    if (!p.success) throw notFound("Image");
    const shop = await findShopBySlug(p.data.slug);
    if (!shop) throw notFound("Image");
    // The row is looked up every time, so a removed photo, or one of another shop, is never served from memory.
    const width = SMALL[String((req.query as { w?: unknown }).w)];
    const key = `${p.data.id}:${width}`;
    const made = width ? smallCopies.get(key) : undefined;
    const img = await withTenant(shop.id, (tx) => tx.image.findUnique({ where: { id: p.data.id }, select: { id: true, bytes: !made } }));
    if (!img) throw notFound("Image");
    const body = made ?? (width ? await smallCopy(key, img.bytes, width) : Buffer.from(img.bytes));
    return reply
      .header("content-type", "image/webp")
      .header("cache-control", "public, max-age=31536000, immutable")
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'")
      .send(body);
  });
}

/** The shop's logo and cover URLs, for the menu page and the owner's Settings. */
export async function brandingOf(tx: Tx, slug: string): Promise<{ logo: string | null; cover: string | null }> {
  const rows = await tx.image.findMany({ where: { kind: { in: BRAND } }, select: { id: true, kind: true } });
  const find = (k: ImageKind) => imageUrl(slug, rows.find((r) => r.kind === k)?.id);
  return { logo: find("logo"), cover: find("cover") };
}

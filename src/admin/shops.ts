import type { FastifyInstance } from "fastify";
import type { ShopTier } from "@prisma/client";
import { z } from "zod";
import { hashSecret } from "../auth/hash.js";
import { recordLoginSuccess } from "../auth/loginLimit.js";
import { config } from "../config.js";
import { prisma } from "../db/client.js";
import { publish } from "../events/bus.js";
import { AppError, badRequest } from "../lib/errors.js";
import { parseMenuCsv, type MenuRow } from "../onboard/csv.js";
import { fillShop, newPassword, newPin, OnboardError, validateShop } from "../onboard/newShop.js";
import { adminDb, adminDbError, adminOf, requireAdmin } from "./auth.js";

/**
 * The operator's few powers (D-29): list, reset a login, add, pause, change plan, switch pickup, the table ring and phone orders (D-34). Every one goes through
 * an admin_* database function that checks the session again and writes the action log in the same
 * transaction. New passwords and PINs are in one reply and nowhere else: never stored, logged or listed.
 */
const ShopParams = z.object({ id: z.string().uuid() });
const OwnerParams = z.object({ id: z.string().uuid(), userId: z.string().uuid() });
const Tier = z.enum(["full", "sink", "menu_only"]);
const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const NewShopBody = z.object({
  name: z.string().max(200),
  owner_email: z.string().max(300),
  owner_name: z.preprocess(blank, z.string().trim().max(80).optional()),
  slug: z.preprocess(blank, z.string().max(60).optional()),
  tables: z.number().int().optional(),
  tier: Tier.optional(),
  gst_registered: z.boolean().optional(),
  tin: z.preprocess(blank, z.string().trim().min(3).max(30).optional()),
  invoice_prefix: z.preprocess(blank, z.string().max(20).optional()),
  menu_csv: z.preprocess(blank, z.string().max(400_000).optional()),
});

type ShopRow = {
  id: string; name: string; slug: string; tier: ShopTier; status: string; created_at: Date;
  owners: { id: string; email: string; name: string }[]; open_bills: number; locked_tablets: number; last_order_at: Date | null;
};

type FeatureRow = { shop_id: string; pickup: boolean; table_ring: boolean; open_pickup: number; phone_orders: boolean; waiting_phone: number };
const FeatureParams = z.object({ id: z.string().uuid(), feature: z.enum(["pickup", "table_ring", "phone_orders"]) });

export async function adminShopRoutes(app: FastifyInstance): Promise<void> {
  const guard = { preHandler: requireAdmin };

  app.get("/admin/api/shops", guard, async (req) => {
    const a = adminOf(req);
    const shops = await adminDb(prisma.$queryRaw<ShopRow[]>`SELECT * FROM admin_shops(${a.sid}::uuid, ${a.hash})`);
    const on = await adminDb(prisma.$queryRaw<FeatureRow[]>`SELECT * FROM admin_features(${a.sid}::uuid, ${a.hash})`);
    const features = new Map(on.map(({ shop_id, ...f }) => [shop_id, f]));
    return { base_url: config.PUBLIC_BASE_URL, shops: shops.map((s) => ({ ...s, features: features.get(s.id) ?? { pickup: false, table_ring: false, open_pickup: 0, phone_orders: false, waiting_phone: 0 } })) };
  });

  app.get("/admin/api/actions", guard, async (req) => {
    const a = adminOf(req);
    return { actions: await adminDb(prisma.$queryRaw<unknown[]>`SELECT * FROM admin_actions(${a.sid}::uuid, ${a.hash}, 100)`) };
  });

  app.post("/admin/api/shops/:id/owners/:userId/reset-password", guard, async (req) => {
    const a = adminOf(req);
    const { id, userId } = OwnerParams.parse(req.params);
    const password = newPassword();
    const hash = await hashSecret(password);
    const [r] = await adminDb(prisma.$queryRaw<{ email: string }[]>`
      SELECT admin_reset_owner_password(${a.sid}::uuid, ${a.hash}, ${id}::uuid, ${userId}::uuid, ${hash}) AS email`);
    if (r) recordLoginSuccess(r.email); // their failed tries must not keep them out now
    req.log.warn({ shop_id: id }, "admin reset an owner password");
    return { email: r?.email, password };
  });

  app.post("/admin/api/shops/:id/reset-pin", guard, async (req) => {
    const a = adminOf(req);
    const { id } = ShopParams.parse(req.params);
    const pin = newPin();
    const hash = await hashSecret(pin);
    await adminDb(prisma.$queryRaw`SELECT 1 FROM (SELECT admin_reset_staff_pin(${a.sid}::uuid, ${a.hash}, ${id}::uuid, ${hash})) x`);
    req.log.warn({ shop_id: id }, "admin reset a staff PIN");
    return { pin };
  });

  app.post("/admin/api/shops/:id/unlock-tablets", guard, async (req) => {
    const a = adminOf(req);
    const { id } = ShopParams.parse(req.params);
    const [r] = await adminDb(prisma.$queryRaw<{ n: number }[]>`SELECT admin_unlock_tablets(${a.sid}::uuid, ${a.hash}, ${id}::uuid) AS n`);
    req.log.warn({ shop_id: id }, "admin unlocked tablets");
    return { unlocked: r?.n ?? 0 };
  });

  app.put("/admin/api/shops/:id/paused", guard, async (req) => {
    const a = adminOf(req);
    const { id } = ShopParams.parse(req.params);
    const { paused } = z.object({ paused: z.boolean() }).parse(req.body);
    const [r] = await adminDb(prisma.$queryRaw<{ status: string }[]>`SELECT admin_set_paused(${a.sid}::uuid, ${a.hash}, ${id}::uuid, ${paused}) AS status`);
    publish(id, { type: "shop.updated" }); // open boards show or drop the "paused" notice at once
    req.log.warn({ shop_id: id, paused }, "admin paused or resumed a restaurant");
    return { status: r?.status };
  });

  app.put("/admin/api/shops/:id/tier", guard, async (req) => {
    const a = adminOf(req);
    const { id } = ShopParams.parse(req.params);
    const { tier } = z.object({ tier: Tier }).parse(req.body);
    await adminDb(prisma.$queryRaw`SELECT 1 FROM (SELECT admin_set_tier(${a.sid}::uuid, ${a.hash}, ${id}::uuid, ${tier})) x`);
    publish(id, { type: "shop.updated" });
    req.log.warn({ shop_id: id, tier }, "admin changed a plan");
    return { tier };
  });

  /** The only way to switch these: the app's database role may not write either column. */
  app.put("/admin/api/shops/:id/features/:feature", guard, async (req) => {
    const a = adminOf(req);
    const { id, feature } = FeatureParams.parse(req.params);
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    const [r] = await adminDb(prisma.$queryRaw<{ n: number }[]>`SELECT admin_set_feature(${a.sid}::uuid, ${a.hash}, ${id}::uuid, ${feature}, ${on}) AS n`);
    publish(id, { type: "shop.updated" });
    req.log.warn({ shop_id: id, feature, on }, "admin switched a feature");
    return { on, open_orders: r?.n ?? 0 };
  });

  /** Same checks as `npm run new-shop`. All or nothing: a bad menu sheet or a taken email adds no restaurant. */
  app.post("/admin/api/shops", { ...guard, bodyLimit: 512 * 1024 }, async (req, reply) => {
    const a = adminOf(req);
    const b = NewShopBody.parse(req.body);
    let menu: MenuRow[] | undefined;
    if (b.menu_csv) {
      const sheet = parseMenuCsv(b.menu_csv);
      if (sheet.errors.length) throw badRequest(`The menu sheet has problems, so nothing was added: ${sheet.errors.slice(0, 8).join(" ")}${sheet.errors.length > 8 ? ` And ${sheet.errors.length - 8} more.` : ""}`);
      menu = sheet.items;
    }
    const input = {
      name: b.name, ownerEmail: b.owner_email, ownerName: b.owner_name, slug: b.slug, tables: b.tables, tier: b.tier,
      gstRegistered: b.gst_registered, tin: b.tin, invoicePrefix: b.invoice_prefix, menu,
    };
    let v: ReturnType<typeof validateShop>;
    try {
      v = validateShop(input);
    } catch (e) {
      if (e instanceof OnboardError) throw new AppError("BAD_REQUEST", 400, e.message);
      throw e;
    }
    const password = newPassword();
    const pin = newPin();
    const [ownerHash, pinHash] = [await hashSecret(password), await hashSecret(pin)];
    try {
      const made = await prisma.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          SELECT admin_create_shop(${a.sid}::uuid, ${a.hash}, ${v.name}, ${v.slug}, ${v.ownerEmail}, ${v.tier},
                                   ${!!b.gst_registered}, ${b.tin ?? null}, ${v.invoicePrefix}) AS id`;
        const shopId = row!.id;
        await tx.$queryRaw`SELECT set_config('app.shop_id', ${shopId}, true)`; // from here on, an ordinary tenant write
        return { shopId, ...(await fillShop(tx, shopId, input, v, { ownerHash, pinHash })) };
      }, { maxWait: 20_000, timeout: 60_000 });
      req.log.warn({ shop_id: made.shopId }, "admin added a restaurant");
      return reply.status(201).send({ id: made.shopId, name: v.name, slug: v.slug, owner_email: v.ownerEmail, password, pin, dishes: made.menuItems.added, tables: made.tables.total });
    } catch (e) {
      throw adminDbError(e);
    }
  });
}

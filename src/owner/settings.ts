import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { authOf, requireOwner } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { brandingOf } from "../media/images.js";
import { AppError } from "../lib/errors.js";
import { isDrinkSection } from "../menu/drinks.js";
import { sendTestMessage } from "../sink/forward.js";
import { ShopUpdate } from "./schemas.js";

const view = (s: Prisma.ShopGetPayload<object>) => ({
  name: s.name,
  slug: s.slug,
  tin: s.tin,
  gst_registered: s.gst_registered,
  prices_include_gst: s.prices_include_gst,
  gst_rate: s.gst_rate.toFixed(2),
  service_charge_rate: s.service_charge_rate.toFixed(2),
  business_day_cutoff: s.business_day_cutoff,
  invoice_prefix: s.invoice_prefix,
  status: s.status,
  tier: s.tier,
  drinks_first: s.drinks_first,
  sink_kind: s.sink_kind,
  sink_target: s.sink_target,
});

/** Shop settings that drive tax and reporting (D-10). Issued invoices are frozen, so edits are safe. */
export async function settingsRoutes(app: FastifyInstance): Promise<void> {
  app.get("/owner/shop", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    return withTenant(shop_id, async (tx) => {
      const shop = await tx.shop.findUniqueOrThrow({ where: { id: shop_id } });
      // So the owner can see which sections the app takes for drinks: it goes by their names (D-41).
      const sections = (await tx.menuItem.findMany({ where: { deleted_at: null }, distinct: ["category"], select: { category: true }, orderBy: { category: "asc" } })).map((m) => m.category);
      return { shop: view(shop), branding: await brandingOf(tx, shop.slug), sections: { drinks: sections.filter(isDrinkSection), food: sections.filter((c) => !isDrinkSection(c)) } };
    });
  });

  app.patch("/owner/shop", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    const b = ShopUpdate.parse(req.body);
    const shop = await withTenant(shop_id, async (tx) => {
      const cur = await tx.shop.findUniqueOrThrow({ where: { id: shop_id } });
      const registered = b.gst_registered ?? cur.gst_registered;
      const tin = b.tin === undefined ? cur.tin : b.tin;
      if (registered && !tin) throw new AppError("TIN_REQUIRED", 400, "A GST-registered shop needs its TIN on every tax invoice.");
      if (b.invoice_prefix && b.invoice_prefix !== cur.invoice_prefix) {
        const counter = await tx.invoiceCounter.findUnique({ where: { shop_id } });
        if (counter && counter.next_serial > 1) {
          throw new AppError("PREFIX_LOCKED", 409, "Invoices have already been issued with the current prefix; it cannot change.");
        }
      }
      return tx.shop.update({
        where: { id: shop_id },
        data: {
          ...b,
          ...(b.gst_rate !== undefined ? { gst_rate: new Prisma.Decimal(b.gst_rate) } : {}),
          ...(b.service_charge_rate !== undefined ? { service_charge_rate: new Prisma.Decimal(b.service_charge_rate) } : {}),
        },
      });
    });
    req.log.info({ changed: Object.keys(b) }, "shop settings changed");
    return { shop: view(shop) };
  });

  /** Sink tier: send a test message so the owner sees the chat id and bot are wired before customers order. */
  app.post("/owner/shop/sink-test", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    const shop = await withTenant(shop_id, (tx) => tx.shop.findUniqueOrThrow({ where: { id: shop_id } }));
    await sendTestMessage(shop, req.log);
    return { ok: true };
  });
}

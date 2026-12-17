import type { FastifyInstance } from "fastify";
import { authOf, requireStaff } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { notFound } from "../lib/errors.js";
import { AvailabilityBody, AvailabilityParams } from "./schemas.js";

/** One-tap sold-out toggle. Orders for unavailable items are refused server-side (orders/create.ts). */
export async function staffMenuRoutes(app: FastifyInstance): Promise<void> {
  app.post("/staff/menu/:id/availability", { preHandler: requireStaff }, async (req) => {
    const { shop_id, device_id } = authOf(req);
    const { id } = AvailabilityParams.parse(req.params);
    const { available } = AvailabilityBody.parse(req.body);
    const item = await withTenant(shop_id, async (tx) => {
      const n = await tx.menuItem.updateMany({ where: { id, deleted_at: null }, data: { available } });
      return n.count ? tx.menuItem.findUnique({ where: { id }, select: { id: true, name: true, available: true } }) : null;
    });
    if (!item) throw notFound("Menu item");
    publish(shop_id, { type: "menu.updated", item_id: id });
    req.log.info({ item_id: id, available, device_id }, "availability changed");
    return { item };
  });
}

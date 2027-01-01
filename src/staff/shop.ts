import type { FastifyInstance } from "fastify";
import { authOf, requireStaff } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { ClosedBody } from "./schemas.js";

/** Close or open the shop for guests' QR codes (D-43, src/menu/closed.ts). Needs a connection: never queued. */
export async function staffShopRoutes(app: FastifyInstance): Promise<void> {
  app.put("/staff/shop/closed", { preHandler: requireStaff }, async (req) => {
    const { shop_id, device_id } = authOf(req);
    const { closed } = ClosedBody.parse(req.body);
    const out = await withTenant(shop_id, async (tx) => {
      // Only from the other state, so a second tablet tapping Close does not move the time it was closed.
      const { count } = await tx.shop.updateMany({ where: { id: shop_id, closed_at: closed ? null : { not: null } }, data: { closed_at: closed ? new Date() : null } });
      const { closed_at } = await tx.shop.findUniqueOrThrow({ where: { id: shop_id }, select: { closed_at: true } });
      return { changed: count > 0, closed_at };
    });
    if (out.changed) {
      publish(shop_id, { type: "shop.updated" });
      req.log.info({ closed, device_id }, "shop closed or opened for guests");
    }
    return { closed_at: out.closed_at?.toISOString() ?? null };
  });
}

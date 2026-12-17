import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { authOf, requireOwner } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { conflict, notFound } from "../lib/errors.js";
import { IdParams, MenuItemCreate, MenuItemUpdate } from "./schemas.js";

/**
 * Manual menu editing (D-14: typing the menu by hand is part of onboarding). Price edits never touch
 * past orders: order_items carry their own snapshots. Delete is soft, so history keeps its item_id.
 */
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

export async function ownerMenuRoutes(app: FastifyInstance): Promise<void> {
  app.get("/owner/menu", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    const items = await withTenant(shop_id, (tx) =>
      tx.menuItem.findMany({ where: { deleted_at: null }, orderBy: [{ sort_order: "asc" }, { name: "asc" }] }),
    );
    return { items };
  });

  app.post("/owner/menu", { preHandler: requireOwner }, async (req, reply) => {
    const { shop_id } = authOf(req);
    const b = MenuItemCreate.parse(req.body);
    try {
      const item = await withTenant(shop_id, async (tx) => {
        const max = await tx.menuItem.aggregate({ _max: { sort_order: true } });
        return tx.menuItem.create({
          data: { ...b, shop_id, price: new Prisma.Decimal(b.price), sort_order: b.sort_order ?? (max._max.sort_order ?? 0) + 10 },
        });
      });
      publish(shop_id, { type: "menu.updated", item_id: item.id });
      return reply.status(201).send({ item });
    } catch (e) {
      if (isUnique(e)) throw conflict("A dish with that name already exists");
      throw e;
    }
  });

  app.patch("/owner/menu/:id", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    const { id } = IdParams.parse(req.params);
    const b = MenuItemUpdate.parse(req.body);
    try {
      const item = await withTenant(shop_id, async (tx) => {
        const n = await tx.menuItem.updateMany({
          where: { id, deleted_at: null },
          data: { ...b, ...(b.price !== undefined ? { price: new Prisma.Decimal(b.price) } : {}) },
        });
        return n.count ? tx.menuItem.findUnique({ where: { id } }) : null;
      });
      if (!item) throw notFound("Menu item");
      publish(shop_id, { type: "menu.updated", item_id: id });
      return { item };
    } catch (e) {
      if (isUnique(e)) throw conflict("A dish with that name already exists");
      throw e;
    }
  });

  /** Soft delete. The name is suffixed so the owner can re-add a dish with the same name later. */
  app.delete("/owner/menu/:id", { preHandler: requireOwner }, async (req, reply) => {
    const { shop_id } = authOf(req);
    const { id } = IdParams.parse(req.params);
    const ok = await withTenant(shop_id, async (tx) => {
      const it = await tx.menuItem.findUnique({ where: { id } });
      if (!it || it.deleted_at) return false;
      await tx.menuItem.update({
        where: { id },
        data: { deleted_at: new Date(), available: false, name: `${it.name} [deleted ${id.slice(0, 8)}]` },
      });
      return true;
    });
    if (!ok) throw notFound("Menu item");
    publish(shop_id, { type: "menu.updated", item_id: id });
    return reply.status(204).send();
  });
}

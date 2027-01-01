import type { FastifyInstance } from "fastify";
import type { Order, OrderItem } from "@prisma/client";
import { authOf, requireStaffEvenPaused } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { AppError, forbidden, notFound } from "../lib/errors.js";
import { esc } from "../lib/html.js";
import { isDrinkSection } from "../menu/drinks.js";
import { TransitionParams } from "../staff/schemas.js";
import { businessDayStart } from "../lib/businessDay.js";
import { lockShopOrders, newPublicId, shortCodeFor } from "./create.js";
import { PublicIdParams } from "./schemas.js";
import { shopIdForPublicId } from "./status.js";

/**
 * Drinks first, food later (D-41). The food is an order of its own on the same bill, so the drinks can be
 * accepted, served and called by themselves, and bills, stock and reports need no new rule. Until the guest
 * asks for the food, or staff start it, it is `pending` but on hold: no ring, no kitchen ticket.
 */
type HoldFields = Pick<Order, "status" | "food_held_at" | "food_asked_at">;
export const isHeld = (o: HoldFields): boolean => o.status === "pending" && !!o.food_held_at && !o.food_asked_at;

/** For a guest's page: the food that waits, with the button that starts it. */
export function foodCard(food: Order & { items: Pick<OrderItem, "name_snapshot" | "qty">[] }): string {
  if (!isHeld(food)) return "";
  const what = food.items.filter((i) => i.qty > 0).map((i) => `${i.qty}&times; ${esc(i.name_snapshot)}`).join(", ");
  return `<section class="card food"><h2>Your food is waiting</h2><p><b>#${esc(food.short_code)}</b> ${what}</p><p class="muted">The kitchen starts when you tap the button. Tap it a little before you want to eat.</p><form method="post" action="/order/${esc(food.public_id)}/food"><button class="btn" type="submit">Start my food now</button></form></section>`;
}
export const FOOD_CSS = `.food{border-color:#F3D19B;background:#FFF9EF}.food h2{margin:0 0 4px;font:italic 900 1.15rem var(--display)}.food p{margin:0 0 8px}.food .btn{width:100%;padding:15px}.st-held{background:#FFF3E3;color:#9A3412}.foodl{display:block;margin:12px 0;font-weight:700}`;

export async function drinksFirstRoutes(app: FastifyInstance): Promise<void> {
  // A plain form, so the same button works on the menu and on the order page, with or without their scripts.
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, _body, done) => done(null, {}));

  /** The guest is ready to eat. Whoever holds the order link may ask; asking twice changes nothing. */
  app.post("/order/:publicId/food", async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && origin !== "null" && new URL(origin).host !== req.headers.host) throw forbidden("Cross-site request refused");
    const p = PublicIdParams.safeParse(req.params);
    if (!p.success) throw notFound("Order");
    const shopId = await shopIdForPublicId(p.data.publicId);
    if (!shopId) throw notFound("Order");
    // One statement: if staff start or cancel it at the same moment, only one of the two finds it on hold.
    const asked = await withTenant(shopId, (tx) =>
      tx.order.updateManyAndReturn({ where: { public_id: p.data.publicId, status: "pending", food_held_at: { not: null }, food_asked_at: null }, data: { food_asked_at: new Date() }, select: { id: true } }));
    if (asked[0]) {
      publish(shopId, { type: "order.items", order_id: asked[0].id });
      req.log.info({ shop_id: shopId, order_id: asked[0].id }, "guest asked for the food");
    }
    return reply.redirect(`/order/${p.data.publicId}`, 303);
  });

  /**
   * Staff: the guest said it to the waiter. Takes the food off a new order and puts it on hold as its own.
   * Only before the order is accepted: afterwards the kitchen has started, and cancelling must stay visible
   * to the owner as a cancel after accepting.
   */
  app.post("/staff/orders/:id/drinks-first", { preHandler: requireStaffEvenPaused }, async (req) => {
    const auth = authOf(req);
    const { id } = TransitionParams.parse(req.params);
    const out = await withTenant(auth.shop_id, async (tx) => {
      await lockShopOrders(tx, auth.shop_id);
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id}::uuid FOR UPDATE`;
      const o = await tx.order.findUnique({
        where: { id },
        include: { shop: true, session: { select: { status: true, is_pickup: true } }, food_order: true, items: { include: { item: { select: { category: true } } } } },
      });
      if (!o || o.session.is_pickup) throw notFound("Order");
      if (o.food_order) return { food: o.food_order, replay: true };
      if (!o.shop.drinks_first) throw new AppError("DRINKS_FIRST_OFF", 403, "Drinks first is off for this restaurant.");
      if (o.session.status !== "open") throw new AppError("SESSION_CLOSED", 409, "This table's bill is already closed");
      if (o.status !== "pending") throw new AppError("ALREADY_ACCEPTED", 409, "The kitchen has already started this order.");
      const live = o.items.filter((i) => i.qty > 0);
      const food = live.filter((i) => !isDrinkSection(i.item.category));
      if (!food.length || food.length === live.length) throw new AppError("NOT_BOTH", 409, "This order does not have both drinks and food.");

      const now = new Date();
      const n = await tx.order.count({ where: { created_at: { gte: businessDayStart(now, o.shop.business_day_cutoff) } } });
      const held = await tx.order.create({
        data: {
          shop_id: o.shop_id, public_id: newPublicId(), session_id: o.session_id, table_id: o.table_id, short_code: shortCodeFor(n + 1),
          customer_id: o.customer_id, drinks_order_id: o.id, food_held_at: now,
        },
      });
      // The lines move as they are: price, GST, note and counted stock stay what they were.
      await tx.orderItem.updateMany({ where: { id: { in: food.map((i) => i.id) } }, data: { order_id: held.id } });
      await tx.orderEvent.create({
        data: { shop_id: o.shop_id, order_id: held.id, from_status: null, to_status: "pending", actor_user_id: auth.user_id, device_id: auth.device_id, reason: `food of #${o.short_code}, for later` },
      });
      return { food: held, replay: false };
    });
    if (!out.replay) {
      publish(auth.shop_id, { type: "order.items", order_id: id });
      publish(auth.shop_id, { type: "session.updated", session_id: out.food.session_id });
      req.log.info({ order_id: id, food_order_id: out.food.id, device_id: auth.device_id }, "food put on hold");
    }
    return { order_id: id, food_order_id: out.food.id, short_code: out.food.short_code };
  });
}

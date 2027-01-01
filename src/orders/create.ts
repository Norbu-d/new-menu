import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { Prisma, type MenuItem, type Order, type Shop, type Table } from "@prisma/client";
import { withTenant, type Tx } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { businessDayStart } from "../lib/businessDay.js";
import { AppError, badRequest, notFound } from "../lib/errors.js";
import { effectiveGstRate, lineGst } from "../lib/money.js";
import { limitOrder } from "../lib/ratelimit.js";
import { findActiveTable, findShopBySlug, readCustomerId } from "../menu/context.js";
import { isDrinkSection } from "../menu/drinks.js";
import { refuseIfClosed } from "../menu/closed.js";
import { MenuParams } from "../menu/schemas.js";
import { CreateOrderBody } from "./schemas.js";
import { takeStock } from "./stock.js";
import { chooseBill, WhoseBill } from "./tableBill.js";
import { forwardOrder } from "../sink/forward.js";

export const newPublicId = (): string => randomBytes(9).toString("base64url"); // 12 chars, 72 bits

/** "A1".."A99", "B1".. : short enough to shout across a kitchen. Resets every business day. */
export function shortCodeFor(n: number): string {
  const letter = String.fromCharCode(65 + (Math.floor((n - 1) / 99) % 26));
  return `${letter}${((n - 1) % 99) + 1}`;
}

type SentItem = { item_id: string; qty: number };
/** `items` is what the order was placed with, so the guest's page can tell which dishes in its cart are not in it. */
type Created = { public_id: string; short_code: string; order_id: string; created: boolean; items: SentItem[] };

/**
 * Place an order for a table. One transaction:
 *  - serialise per shop (advisory lock) so the choice of bill and the daily short code cannot race,
 *  - replay the same client_ref -> return the existing order (flaky 4G retries),
 *  - refuse when staff have closed the shop (menu/closed.ts),
 *  - refuse unavailable / deleted items server-side,
 *  - if the guest wants drinks first, make two orders: the drinks, and the food on hold (drinksFirst.ts),
 *  - choose the bill (tableBill.ts): this phone's, the table's current one, a new one, or ask the guest,
 *  - snapshot price and GST rate onto every line, append the creation event,
 *  - lower the stock of counted items (orders/stock.ts); a replay returns earlier, so never twice.
 */
export async function placeOrder(shop: Shop, table: Table, body: CreateOrderBody, customerId: string): Promise<Created> {
  const result = await withTenant(shop.id, async (tx): Promise<Created> => {
    await lockShopOrders(tx, shop.id);

    const existing = await tx.order.findUnique({
      where: { shop_id_client_ref: { shop_id: shop.id, client_ref: body.client_ref } },
      include: { items: { select: { item_id: true, qty: true, removed_qty: true } }, food_order: { select: { items: { select: { item_id: true, qty: true, removed_qty: true } } } } },
    });
    if (existing) {
      // Food that waits is an order of its own, but the guest sent it in the same cart.
      const items = [...existing.items, ...(existing.food_order?.items ?? [])].map((i) => ({ item_id: i.item_id, qty: i.qty + i.removed_qty }));
      return { public_id: existing.public_id, short_code: existing.short_code, order_id: existing.id, created: false, items };
    }

    await refuseIfClosed(tx, shop.id);

    const lines = mergeLines(body.items);
    const byId = await loadOrderable(tx, lines);

    const session = await chooseBill(tx, shop.id, table.id, customerId, body.party);
    const at = { tableId: table.id, sessionId: session.id, customerId, byId };
    const drinks = lines.filter((l) => isDrinkSection(byId.get(l.item_id)!.category));
    const later = !!body.food_later && shop.drinks_first && drinks.length > 0 && drinks.length < lines.length;
    const order = await addOrder(tx, shop, { ...at, clientRef: body.client_ref, lines: later ? drinks : lines });
    if (later) {
      const food = await addOrder(tx, shop, { ...at, clientRef: null, lines: lines.filter((l) => !drinks.includes(l)), foodOf: order.id });
      await tx.orderEvent.create({
        data: { shop_id: shop.id, order_id: food.id, from_status: null, to_status: "pending", reason: `food of #${order.short_code}, for later` },
      });
    }
    await tx.orderEvent.create({
      data: { shop_id: shop.id, order_id: order.id, from_status: null, to_status: "pending", reason: "customer order" },
    });
    return { public_id: order.public_id, short_code: order.short_code, order_id: order.id, created: true, items: lines.map((l) => ({ item_id: l.item_id, qty: l.qty })) };
  });

  if (result.created) {
    publish(shop.id, { type: "order.created", order_id: result.order_id, short_code: result.short_code, table_label: table.label });
  }
  return result;
}

/** One order at a time per shop: bills are opened or joined, short codes counted and stock taken in turn. */
export const lockShopOrders = (tx: Tx, shopId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${shopId}, 7301))`;

type Line = ReturnType<typeof mergeLines>[number];

/** Price, GST rate and name frozen from the menu row as it is now. */
export function orderLine(shop: Shop, m: MenuItem, l: Line) {
  const rate = effectiveGstRate(shop, m);
  const gst = lineGst(m.price, l.qty, rate, shop.prices_include_gst);
  const listed = m.price.mul(l.qty);
  return {
    item_id: m.id,
    name_snapshot: m.name,
    price_snapshot: m.price,
    gst_rate_snapshot: rate,
    gst_amount: gst,
    line_total: shop.prices_include_gst ? listed : listed.add(gst),
    qty: l.qty,
    note: l.note || null,
  };
}

/** The order row and its lines, stock lowered. Needs lockShopOrders. `served`: a counter sale, handed over already. `foodOf`: food on hold, with the drinks order it belongs to (D-41). */
export async function addOrder(
  tx: Tx, shop: Shop,
  o: { tableId: string; sessionId: string; clientRef: string | null; customerId?: string; lines: Line[]; byId: Map<string, MenuItem>; served?: Date; foodOf?: string },
): Promise<Order> {
  const counted = await takeStock(tx, o.lines, o.byId);
  const n = await tx.order.count({ where: { created_at: { gte: businessDayStart(new Date(), shop.business_day_cutoff) } } });
  const order = await tx.order.create({
    data: {
      shop_id: shop.id,
      public_id: newPublicId(),
      session_id: o.sessionId,
      table_id: o.tableId,
      short_code: shortCodeFor(n + 1),
      client_ref: o.clientRef,
      customer_id: o.customerId ?? null,
      ...(o.served ? { status: "served", accepted_at: o.served, completed_at: o.served } : {}),
      ...(o.foodOf ? { drinks_order_id: o.foodOf, food_held_at: new Date() } : {}),
    },
  });
  await tx.orderItem.createMany({
    data: o.lines.map((l) => ({ shop_id: shop.id, order_id: order.id, stock_taken: counted.has(l.item_id), ...orderLine(shop, o.byId.get(l.item_id)!, l) })),
  });
  return order;
}

/** The menu rows for these lines, refusing deleted or sold-out items. Prices come from here, never
 *  from the client. Shared by the full tier (placeOrder) and the sink tier (src/sink/forward.ts). */
export async function loadOrderable(tx: Tx, lines: { item_id: string }[]): Promise<Map<string, MenuItem>> {
  const ids = [...new Set(lines.map((l) => l.item_id))];
  const menu = await tx.menuItem.findMany({ where: { id: { in: ids } } });
  const byId = new Map(menu.map((m) => [m.id, m]));
  const missing = ids.filter((id) => !byId.has(id) || byId.get(id)!.deleted_at);
  if (missing.length) throw new AppError("ITEM_NOT_FOUND", 409, "Some items are no longer on the menu. Please refresh.");
  const soldOut = ids.map((id) => byId.get(id)!).filter((m) => !m.available);
  if (soldOut.length) {
    throw new AppError("ITEM_UNAVAILABLE", 409, `Sold out: ${soldOut.map((m) => m.name).join(", ")}. Please remove and try again.`);
  }
  return byId;
}

/** Same item with the same note -> one line with summed qty. */
export function mergeLines(items: CreateOrderBody["items"]) {
  const m = new Map<string, { item_id: string; qty: number; note: string }>();
  for (const i of items) {
    const note = i.note ?? "";
    const key = `${i.item_id}\u0000${note}`;
    const prev = m.get(key);
    if (prev) prev.qty = Math.min(50, prev.qty + i.qty);
    else m.set(key, { item_id: i.item_id, qty: i.qty, note });
  }
  return [...m.values()];
}

export async function orderRoutes(app: FastifyInstance): Promise<void> {
  app.post("/m/:slug/t/:token/orders", async (req, reply) => {
    const params = MenuParams.safeParse(req.params);
    if (!params.success) throw notFound("Table");
    const body = CreateOrderBody.parse(req.body);

    const shop = await findShopBySlug(params.data.slug);
    if (!shop) throw notFound("Shop");
    if (shop.status === "suspended") throw new AppError("SHOP_SUSPENDED", 403, "This restaurant is not taking orders right now.");

    if (shop.tier === "menu_only") {
      throw new AppError("ORDERING_DISABLED", 403, "This menu is for viewing only. Please order with the staff.");
    }

    const customerId = readCustomerId(req);
    if (!customerId) throw badRequest("Please reload the menu and try again.");

    const table = await findActiveTable(shop.id, params.data.token);
    if (!table) throw notFound("Table");

    limitOrder({ tableId: table.id, deviceId: customerId, ip: req.ip });

    if (shop.tier === "sink") {
      // Nothing stored: validated and priced here, forwarded to the counter's messenger (Phase 8).
      const f = await forwardOrder(shop, table, body, req.log);
      req.log.info({ shop_id: shop.id, sink: shop.sink_kind, replay: f.replay }, "customer order forwarded");
      const back = `/m/${encodeURIComponent(shop.slug)}/t/${encodeURIComponent(table.token)}?sent=${f.ref}`;
      return reply.status(f.replay ? 200 : 201).send({ ref: f.ref, forwarded: true, items: f.items, status_url: back });
    }

    try {
      const r = await placeOrder(shop, table, body, customerId);
      req.log.info({ shop_id: shop.id, order_id: r.order_id, created: r.created }, "customer order");
      return reply.status(r.created ? 201 : 200).send({
        public_id: r.public_id,
        short_code: r.short_code,
        items: r.items,
        status_url: `/order/${r.public_id}`,
      });
    } catch (err) {
      if (err instanceof WhoseBill) {
        return reply.status(err.httpStatus).send({ error: { code: err.code, message: err.message, options: err.options } });
      }
      // Two first-orders racing on different processes would hit the one-open-session index.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new AppError("RETRY", 409, "Please tap order again.");
      }
      throw err;
    }
  });
}

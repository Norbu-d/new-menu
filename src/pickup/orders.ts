import { randomBytes } from "node:crypto";
import type { PickupSettings, Shop } from "@prisma/client";
import { withTenant, type Tx } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { AppError } from "../lib/errors.js";
import { addOrder, loadOrderable, lockShopOrders, mergeLines } from "../orders/create.js";
import { refuseIfClosed } from "../menu/closed.js";
import type { PickupOrderBody } from "./schemas.js";

/**
 * Pickup orders (D-33): one QR code for the whole shop, one named order and one bill per guest, collected
 * at the counter. Stored as normal orders and bills on a hidden "Pickup" table, so serials, revenue, the
 * cash check and the cancellation report count them with no second set of rules.
 */
export const newToken = () => randomBytes(12).toString("base64url");

/**
 * The shop's settings, or null when it never had pickup or the table ring. `enabled` and `ring_tables` are
 * the operator's switches (src/admin/shops.ts). Off stops new orders only: open ones are finished as usual,
 * so everything except placing an order and the owner's settings works without looking at `enabled`.
 */
export const pickupSettings = (tx: Tx, shopId: string): Promise<PickupSettings | null> => tx.pickupSettings.findUnique({ where: { shop_id: shopId } });

/** "Dorji 2", "dorji2" and "DORJI-2" are the same name when called out loud. */
export const nameKey = (name: string) => name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");

/** Taken = on an order that is not yet collected or cancelled. Nothing has to release a name by hand. */
export const holder = (tx: Tx, key: string) =>
  tx.pickupOrder.findFirst({ where: { name_key: key, order: { status: { in: ["pending", "preparing"] } } }, select: { customer_id: true } });

const MAX_NAME = 20;
export async function freeName(tx: Tx, name: string): Promise<string> {
  const base = name.replace(/[\s\d]+$/, "") || name;
  for (let n = 2; ; n++) {
    const tail = ` ${n}`;
    const next = `${[...base].slice(0, MAX_NAME - tail.length).join("").trimEnd()}${tail}`;
    if (!(await holder(tx, nameKey(next)))) return next;
  }
}

export async function pickupTable(tx: Tx, shopId: string): Promise<string> {
  const found = await tx.table.findFirst({ where: { is_pickup: true }, select: { id: true } });
  if (found) return found.id;
  const taken = new Set((await tx.table.findMany({ select: { label: true } })).map((t) => t.label));
  let label = "Pickup";
  for (let n = 2; taken.has(label); n++) label = `Pickup ${n}`;
  return (await tx.table.create({ data: { shop_id: shopId, label, token: newToken(), is_counter: true, is_pickup: true, active: false }, select: { id: true } })).id;
}

export type Placed = { kind: "ok"; created: boolean; public_id: string; short_code: string; order_id: string; items: { item_id: string; qty: number }[] };
export type Taken = { kind: "taken"; suggestion: string; mine: boolean };

/** The shop's order lock makes the name check safe: two guests cannot take the same name at once. */
export async function placePickup(shop: Shop, payFirst: boolean, customerId: string, body: PickupOrderBody): Promise<Placed | Taken> {
  const out = await withTenant(shop.id, async (tx): Promise<Placed | Taken> => {
    await lockShopOrders(tx, shop.id);
    const prior = await tx.order.findUnique({
      where: { shop_id_client_ref: { shop_id: shop.id, client_ref: body.client_ref } },
      include: { items: { select: { item_id: true, qty: true, removed_qty: true } } },
    });
    if (prior) {
      const items = prior.items.map((i) => ({ item_id: i.item_id, qty: i.qty + i.removed_qty }));
      return { kind: "ok", created: false, public_id: prior.public_id, short_code: prior.short_code, order_id: prior.id, items };
    }
    await refuseIfClosed(tx, shop.id);
    const key = nameKey(body.name);
    const other = await holder(tx, key);
    if (other) return { kind: "taken", suggestion: await freeName(tx, body.name), mine: other.customer_id === customerId };

    const lines = mergeLines(body.items);
    const byId = await loadOrderable(tx, lines);
    const tableId = await pickupTable(tx, shop.id);
    const session = await tx.tableSession.create({ data: { shop_id: shop.id, table_id: tableId, is_pickup: true } });
    const order = await addOrder(tx, shop, { tableId, sessionId: session.id, clientRef: body.client_ref, lines, byId });
    await tx.pickupOrder.create({ data: { order_id: order.id, shop_id: shop.id, name: body.name, name_key: key, customer_id: customerId, pay_first: payFirst } });
    await tx.orderEvent.create({ data: { shop_id: shop.id, order_id: order.id, from_status: null, to_status: "pending", reason: "pickup order" } });
    return { kind: "ok", created: true, public_id: order.public_id, short_code: order.short_code, order_id: order.id, items: lines.map((l) => ({ item_id: l.item_id, qty: l.qty })) };
  });
  if (out.kind === "ok" && out.created) publish(shop.id, { type: "order.created", order_id: out.order_id, short_code: out.short_code, table_label: "Pickup" });
  return out;
}

/** A pickup bill holds one order: once that is cancelled there is nothing left to pay, so close it too. */
export async function voidIfEmpty(tx: Tx, sessionId: string, userId: string | null): Promise<void> {
  await tx.tableSession.updateMany({
    where: { id: sessionId, status: "open", is_pickup: true, orders: { every: { status: "cancelled" } } },
    data: { status: "void", closed_at: new Date(), closed_by: userId },
  });
}

/** The owner may cancel a pickup order from the Orders page; every other step has its own route (staff.ts). */
export function refuseOnTableBoard(to: string): void {
  if (to !== "cancelled") throw new AppError("PICKUP_ORDER", 409, "This is a pickup order. Reload the board to continue with it.");
}

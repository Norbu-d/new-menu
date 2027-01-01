import { randomUUID } from "node:crypto";
import type { PhoneOrder, Prisma, Shop } from "@prisma/client";
import type { AuthContext } from "../auth/guard.js";
import type { Tx } from "../db/tenant.js";
import { AppError, notFound } from "../lib/errors.js";
import { addOrder, loadOrderable, lockShopOrders, mergeLines } from "../orders/create.js";
import { chooseBill } from "../orders/tableBill.js";
import { freeName, holder, nameKey, pickupSettings, pickupTable } from "../pickup/orders.js";
import type { PhoneItem } from "./board.js";
import type { PhoneOrderBody, SeatBody } from "./schemas.js";

/**
 * Orders taken on the phone (D-38). Saved as their own row, not as an order, until staff start them. Started,
 * one is a pickup order (D-33) in the caller's name. If they eat in, giving them a table moves that order
 * to the table's bill, and from then on it is an ordinary table order.
 */
const DAY = 24 * 3600 * 1000;
const KEEP_NUMBERS = 30 * DAY;

async function lockPhone(tx: Tx, id: string): Promise<PhoneOrder | null> {
  await tx.$queryRaw`SELECT id FROM phone_orders WHERE id = ${id}::uuid FOR UPDATE`;
  return tx.phoneOrder.findUnique({ where: { id } });
}
const gone = (p: PhoneOrder) => new AppError("STALE", 409, `This phone order was already ${p.status}.`);

/** New, or changed while it waits. Sending the same one twice changes nothing. */
export async function savePhoneOrder(tx: Tx, auth: AuthContext, id: string, b: PhoneOrderBody): Promise<void> {
  const old = await lockPhone(tx, id);
  if (old && old.status !== "waiting") throw gone(old);
  if (!old && !(await pickupSettings(tx, auth.shop_id))?.phone_orders) throw new AppError("PHONE_OFF", 403, "Phone orders are off for this restaurant.");

  const now = Date.now();
  const due = b.due_at.getTime();
  // A few minutes of grace for "now". An old time may stay when only the dishes change.
  if (due < now - 10 * 60_000 && due !== old?.due_at.getTime()) throw new AppError("TIME_PASSED", 400, "That time has already passed.");
  if (due > now + 60 * DAY) throw new AppError("TOO_FAR", 400, "Choose a day in the next 60 days.");

  // A dish that is sold out now may be back by then, so that is only checked when the order is started.
  const lines = mergeLines(b.items);
  const menu = new Map((await tx.menuItem.findMany({ where: { id: { in: lines.map((l) => l.item_id) }, deleted_at: null }, select: { id: true, name: true } })).map((m) => [m.id, m.name]));
  if (lines.some((l) => !menu.has(l.item_id))) throw new AppError("ITEM_NOT_FOUND", 409, "A dish is no longer on the menu. Take it off and save again.");
  const items: PhoneItem[] = lines.map((l) => ({ item_id: l.item_id, name: menu.get(l.item_id)!, qty: l.qty, note: l.note || null }));

  const data = {
    kind: b.kind, name: b.name, phone: b.phone ?? null, note: b.note ?? null,
    due_at: b.due_at, ring_at: new Date(due - b.ring_before * 60_000), items: items as unknown as Prisma.InputJsonValue,
  };
  if (old) await tx.phoneOrder.update({ where: { id }, data });
  else await tx.phoneOrder.create({ data: { id, shop_id: auth.shop_id, created_by: auth.user_id, device_id: auth.device_id, ...data } });
  await tx.phoneOrder.updateMany({ where: { phone: { not: null }, closed_at: { lt: new Date(now - KEEP_NUMBERS) } }, data: { phone: null } });
}

/** The open bill at that table these guests go on. Throws WhoseBill when staff have to say. */
async function billAt(tx: Tx, shopId: string, seat: SeatBody): Promise<string> {
  const table = await tx.table.findFirst({ where: { id: seat.table_id, active: true, is_counter: false }, select: { id: true } });
  if (!table) throw notFound("Table");
  // No phone of theirs is known yet, so a new id: it never matches a guest who already ordered there.
  return (await chooseBill(tx, shopId, table.id, randomUUID(), seat.party)).id;
}

export type Started = { order_id: string; short_code: string; name: string; replay: boolean };

/** Cook it now: makes the real order at today's menu and prices, already accepted. */
export async function startPhoneOrder(tx: Tx, auth: AuthContext, id: string, seat: SeatBody | null): Promise<Started> {
  await lockShopOrders(tx, auth.shop_id);
  const p = await lockPhone(tx, id);
  if (!p) throw notFound("Phone order");
  if (p.status === "started") {
    const o = await tx.order.findUniqueOrThrow({ where: { id: p.order_id! }, select: { id: true, short_code: true } });
    return { order_id: o.id, short_code: o.short_code, name: p.name, replay: true };
  }
  if (p.status !== "waiting") throw gone(p);
  if (seat && p.kind !== "eat_in") throw new AppError("NOT_EATING_IN", 409, "This order is for collecting.");

  const shop: Shop = await tx.shop.findUniqueOrThrow({ where: { id: auth.shop_id } });
  const lines = (p.items as PhoneItem[]).map((i) => ({ item_id: i.item_id, qty: i.qty, note: i.note ?? "" }));
  const byId = await loadOrderable(tx, lines);

  let tableId: string, sessionId: string;
  if (seat) {
    tableId = seat.table_id;
    sessionId = await billAt(tx, shop.id, seat);
  } else {
    tableId = await pickupTable(tx, shop.id);
    sessionId = (await tx.tableSession.create({ data: { shop_id: shop.id, table_id: tableId, is_pickup: true } })).id;
  }
  const order = await addOrder(tx, shop, { tableId, sessionId, clientRef: id, lines, byId });
  let name = p.name;
  if (!seat) {
    if (await holder(tx, nameKey(name))) name = await freeName(tx, name);
    // Staff chose to start it, so "pay first" does not hold it back.
    await tx.pickupOrder.create({ data: { order_id: order.id, shop_id: shop.id, name, name_key: nameKey(name), pay_first: false } });
  }
  const now = new Date();
  await tx.order.update({ where: { id: order.id }, data: { status: "preparing", accepted_at: now } });
  const who = { shop_id: shop.id, order_id: order.id, actor_user_id: auth.user_id, device_id: auth.device_id };
  await tx.orderEvent.create({ data: { ...who, from_status: null, to_status: "pending", reason: "phone order", created_at: now } });
  await tx.orderEvent.create({ data: { ...who, from_status: "pending", to_status: "preparing", created_at: new Date(now.getTime() + 1) } });
  await tx.phoneOrder.update({ where: { id }, data: { status: "started", order_id: order.id, closed_at: now, closed_by: auth.user_id } });
  return { order_id: order.id, short_code: order.short_code, name, replay: false };
}

/** They arrived after cooking started: `orderId` moves from its own bill to the table's. */
export async function seatPhoneOrder(tx: Tx, auth: AuthContext, orderId: string, seat: SeatBody): Promise<{ replay: boolean }> {
  await lockShopOrders(tx, auth.shop_id);
  await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
  const o = await tx.order.findUnique({ where: { id: orderId }, include: { pickup: true, phone: true } });
  if (!o?.phone || o.phone.kind !== "eat_in") throw notFound("Phone order");
  if (!o.pickup) {
    if (o.table_id === seat.table_id) return { replay: true };
    throw new AppError("STALE", 409, "These guests already have a table.");
  }
  if (o.status !== "preparing") throw new AppError("STALE", 409, `This order is already ${o.status}.`);
  const dest = await billAt(tx, auth.shop_id, seat);
  await tx.order.update({ where: { id: o.id }, data: { session_id: dest, table_id: seat.table_id } });
  await tx.pickupOrder.delete({ where: { order_id: o.id } });
  await tx.tableSession.update({ where: { id: o.session_id }, data: { status: "void", closed_at: new Date(), closed_by: auth.user_id } });
  return { replay: false };
}

/** Called off, or nobody came, before cooking. The owner sees it on the Cancellations page. */
export async function cancelPhoneOrder(tx: Tx, auth: AuthContext, id: string, reason: string): Promise<{ replay: boolean }> {
  const p = await lockPhone(tx, id);
  if (!p) throw notFound("Phone order");
  if (p.status === "cancelled") return { replay: true };
  if (p.status !== "waiting") throw gone(p);
  await tx.phoneOrder.update({ where: { id }, data: { status: "cancelled", cancel_reason: reason, closed_at: new Date(), closed_by: auth.user_id } });
  return { replay: false };
}

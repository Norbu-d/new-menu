import { randomInt } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import type { Shop, Table } from "@prisma/client";
import { withTenant } from "../db/tenant.js";
import { AppError } from "../lib/errors.js";
import { D, ZERO } from "../lib/money.js";
import { loadOrderable, mergeLines } from "../orders/create.js";
import type { CreateOrderBody } from "../orders/schemas.js";
import { SinkDeliveryError, sinkFor, type SinkOrder } from "./index.js";

const ALPHABET = "ACDEFGHJKMNPQRTUVWXY34679"; // no 0/O, 1/I/L, 2/Z, 5/S, 8/B: read out loud at a counter
export const newSinkRef = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

/**
 * Idempotency without a database: a flaky-4G retry of the same cart (same client_ref) must not send
 * the order twice. In-flight and recent sends are remembered in memory for 15 minutes. A process
 * restart forgets them, which at worst duplicates one message: acceptable for a tier that stores
 * nothing, and the staff see the same ref twice.
 */
type SentItem = { item_id: string; qty: number };
const TTL_MS = 15 * 60_000;
const MAX_KEYS = 10_000;
const recent = new Map<string, { at: number; ref: Promise<string>; items: SentItem[] }>();

function remember(key: string, ref: Promise<string>, items: SentItem[]) {
  const now = Date.now();
  if (recent.size >= MAX_KEYS) {
    for (const [k, v] of recent) if (now - v.at > TTL_MS || recent.size >= MAX_KEYS) recent.delete(k);
  }
  recent.set(key, { at: now, ref, items });
}

export function resetSinkMemory(): void {
  recent.clear();
}

export async function buildSinkOrder(shop: Shop, table: Table, body: CreateOrderBody, ref: string): Promise<SinkOrder> {
  const lines = mergeLines(body.items);
  const byId = await withTenant(shop.id, (tx) => loadOrderable(tx, lines));
  let total = ZERO;
  const out = lines.map((l) => {
    const m = byId.get(l.item_id)!;
    const lineTotal = D(m.price).mul(l.qty); // menu (listed) price, as the customer saw it
    total = total.add(lineTotal);
    return { name: m.name, qty: l.qty, note: l.note, line_total: lineTotal.toFixed(2) };
  });
  return { shop_name: shop.name, table_label: table.label, ref, lines: out, total: total.toFixed(2), placed_at: new Date() };
}

/** Validate + price server-side, forward, remember. Returns the customer-facing ref. */
export async function forwardOrder(shop: Shop, table: Table, body: CreateOrderBody, log: FastifyBaseLogger): Promise<{ ref: string; replay: boolean; items: SentItem[] }> {
  if (!shop.sink_kind || !shop.sink_target) {
    throw new AppError("SINK_NOT_SET_UP", 503, "Online ordering is not set up yet. Please order with the staff.");
  }
  const key = `${shop.id}:${table.id}:${body.client_ref}`;
  const hit = recent.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return { ref: await hit.ref, replay: true, items: hit.items };

  const items = mergeLines(body.items).map((l) => ({ item_id: l.item_id, qty: l.qty }));
  const kind = shop.sink_kind;
  const target = shop.sink_target;
  const pending = (async () => {
    const order = await buildSinkOrder(shop, table, body, newSinkRef());
    try {
      await sinkFor(kind).send(target, order);
    } catch (err) {
      if (err instanceof SinkDeliveryError) {
        log.warn({ shop_id: shop.id, sink: kind, reason: err.reason }, "order sink failed");
        throw new AppError("SINK_FAILED", 502, "Could not reach the counter. Please tell the staff your order.");
      }
      throw err;
    }
    return order.ref;
  })();
  remember(key, pending, items);
  try {
    return { ref: await pending, replay: false, items };
  } catch (err) {
    recent.delete(key); // failed: a retry must really retry
    throw err;
  }
}

/** Owner's "send test message" in Settings: proves the chat id and bot are wired up. */
export async function sendTestMessage(shop: Shop, log: FastifyBaseLogger): Promise<void> {
  if (!shop.sink_kind || !shop.sink_target) throw new AppError("SINK_NOT_SET_UP", 400, "Set the messenger and chat id first.");
  try {
    await sinkFor(shop.sink_kind).send(shop.sink_target, {
      shop_name: shop.name, table_label: "", ref: "TEST", lines: [], total: "0.00", placed_at: new Date(), test: true,
    });
  } catch (err) {
    if (err instanceof SinkDeliveryError) {
      log.warn({ shop_id: shop.id, sink: shop.sink_kind, reason: err.reason }, "order sink test failed");
      throw new AppError("SINK_FAILED", 502, `Test failed: ${err.reason}`);
    }
    throw err;
  }
}

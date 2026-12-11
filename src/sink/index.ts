import type { SinkKind } from "@prisma/client";
import { telegramSink } from "./telegram.js";
import { SinkDeliveryError, type OrderSink } from "./types.js";

export { SinkDeliveryError, type OrderSink, type SinkLine, type SinkOrder } from "./types.js";

/**
 * Sink tier (D-13): an order is validated and priced server-side, then forwarded to a messenger the
 * counter phone already has open. Nothing is stored. Adapters are swappable per shop; only the
 * interface makes Telegram and WhatsApp interchangeable, not their economics.
 */
const adapters = new Map<SinkKind, OrderSink>([["telegram", telegramSink]]);

export function sinkFor(kind: SinkKind): OrderSink {
  const s = adapters.get(kind);
  if (!s) throw new SinkDeliveryError(`no adapter for ${kind}`);
  return s;
}

/** Tests only: swap an adapter for a fake. Returns a restore function. */
export function replaceSinkForTests(kind: SinkKind, sink: OrderSink): () => void {
  const prev = adapters.get(kind);
  adapters.set(kind, sink);
  return () => {
    if (prev) adapters.set(kind, prev);
    else adapters.delete(kind);
  };
}

import { EventEmitter } from "node:events";

/**
 * In-process, per-shop event bus. Writers publish AFTER their transaction commits; Phase 4's
 * `events/sse.ts` subscribes and fans out to staff screens. Single process (D-02), so no broker.
 */
export type ShopEvent =
  | { type: "order.created"; order_id: string; short_code: string; table_label: string }
  | { type: "order.status"; order_id: string; from: string; to: string }
  | { type: "order.items"; order_id: string }
  | { type: "order.called"; order_id: string }
  | { type: "session.updated"; session_id: string }
  | { type: "menu.updated"; item_id: string }
  | { type: "shop.updated" }
  | { type: "device.revoked"; device_id: string };

const emitter = new EventEmitter();
emitter.setMaxListeners(0); // one listener per connected staff screen

const channel = (shopId: string) => `shop:${shopId}`;

export function publish(shopId: string, event: ShopEvent): void {
  emitter.emit(channel(shopId), event);
}

export function subscribe(shopId: string, fn: (e: ShopEvent) => void): () => void {
  emitter.on(channel(shopId), fn);
  return () => emitter.off(channel(shopId), fn);
}

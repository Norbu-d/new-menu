import { z } from "zod";
import { PAYMENT_APP_KEYS } from "../billing/paymentApps.js";
import { CreateOrderBody } from "../orders/schemas.js";

export const OrderStatusEnum = z.enum(["pending", "preparing", "served", "cancelled"]);

export const TransitionParams = z.object({ id: z.string().uuid() });

export const TransitionBody = z
  .object({
    /** Client-generated UUID; becomes the order_events id, so a replayed offline action is a no-op. */
    action_id: z.string().uuid(),
    /** The status the device believed the order had. Mismatch -> 409 STALE (someone else moved it). */
    from: OrderStatusEnum,
    to: OrderStatusEnum,
    reason: z.string().trim().max(200).optional(),
  })
  .refine((b) => b.to !== "cancelled" || (b.reason && b.reason.length >= 3), {
    message: "A reason is required to cancel an order",
    path: ["reason"],
  });
export type TransitionBody = z.infer<typeof TransitionBody>;

export const AvailabilityParams = z.object({ id: z.string().uuid() });
export const AvailabilityBody = z.object({ available: z.boolean() });

export const ClosedBody = z.object({ closed: z.boolean() });

export const SseQuery = z.object({ ticket: z.string().min(20).max(1000) });

export const RemoveLineParams = z.object({ id: z.string().uuid(), lineId: z.string().uuid() });
export const RemoveLineBody = z.object({
  /** Client-generated UUID; becomes the order_item_removals id, so a retried tap is a no-op. */
  action_id: z.string().uuid(),
  qty: z.number().int().min(1).max(50),
  reason: z.string().trim().min(3, "A reason is required to remove items").max(200),
});
export type RemoveLineBody = z.infer<typeof RemoveLineBody>;

export const CounterQuoteBody = CreateOrderBody.pick({ items: true });
export const CounterSaleBody = CreateOrderBody.extend({
  /** What the guest was asked to pay: refused if the bill comes to anything else. */
  expected_total: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/),
  payment_method: z.enum(["cash", "online", "other"]),
  payment_app: z.enum(PAYMENT_APP_KEYS).optional(),
}).transform((b) => ({ ...b, payment_app: b.payment_method === "online" ? (b.payment_app ?? null) : null }));

import { z } from "zod";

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

export const SseQuery = z.object({ ticket: z.string().min(20).max(1000) });

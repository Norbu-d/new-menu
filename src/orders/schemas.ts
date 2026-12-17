import { z } from "zod";

export const CreateOrderBody = z.object({
  /** Idempotency key generated once per cart in the browser. */
  client_ref: z.string().uuid(),
  items: z
    .array(
      z.object({
        item_id: z.string().uuid(),
        qty: z.number().int().min(1).max(50),
        note: z.string().trim().max(140).optional(),
      }),
    )
    .min(1)
    .max(50),
});
export type CreateOrderBody = z.infer<typeof CreateOrderBody>;

export const PublicIdParams = z.object({
  publicId: z.string().regex(/^[A-Za-z0-9_-]{12}$/),
});

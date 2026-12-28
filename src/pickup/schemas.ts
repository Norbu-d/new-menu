import { z } from "zod";
import { CloseBody } from "../billing/schemas.js";
import { CreateOrderBody, PublicIdParams } from "../orders/schemas.js";
import { MenuParams } from "../menu/schemas.js";

export { PublicIdParams };
export const PickupParams = MenuParams; // /p/:slug/:token

/** Shown on the counter screen and called out, so: letters and digits of any script, 1 to 20 characters. */
const Name = z
  .string()
  .transform((s) => s.normalize("NFKC").trim().replace(/\s+/g, " "))
  .refine((s) => [...s].length <= 20 && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .'-]*$/u.test(s), "Use up to 20 letters or numbers for the name.");
export const PickupOrderBody = CreateOrderBody.extend({ name: Name });
export type PickupOrderBody = z.infer<typeof PickupOrderBody>;

export const OrderParams = z.object({ id: z.string().uuid() });
export const CancelBody = z.object({ reason: z.string().trim().min(3, "A reason is required to cancel an order").max(200) });
/** `expected_total`: what staff asked the guest for. Refused if the bill has changed since. */
export const PayBody = z.intersection(CloseBody, z.object({ expected_total: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/) }));
export const SettingsBody = z.strictObject({ pay_first: z.boolean().optional(), ring_tables: z.boolean().optional() });

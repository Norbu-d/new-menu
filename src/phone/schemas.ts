import { z } from "zod";
import { CreateOrderBody } from "../orders/schemas.js";
import { PickupOrderBody } from "../pickup/schemas.js";

export const PhoneParams = z.object({ id: z.string().uuid() });
const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

/** The whole order, each time it is saved. */
export const PhoneOrderBody = z.object({
  kind: z.enum(["collect", "eat_in"]),
  name: PickupOrderBody.shape.name, // called out at the counter like any other, so the same rule
  phone: z.preprocess(blank, z.string().trim().regex(/^\+?[\d ()-]{6,20}$/, "Check the phone number.").nullish()),
  note: z.preprocess(blank, z.string().trim().max(200).nullish()),
  due_at: z.string().datetime({ offset: true }).transform((s) => new Date(s)),
  /** How long before that the kitchen is told. */
  ring_before: z.number().int().min(0).max(24 * 60),
  items: CreateOrderBody.shape.items,
});
export type PhoneOrderBody = z.infer<typeof PhoneOrderBody>;

/** `party`: the staff's answer when the table already has an unpaid bill, as on the guest's page (D-37). */
const Seat = { table_id: z.string().uuid(), party: z.enum(["join", "new"]).optional() };
export const SeatBody = z.object(Seat);
export type SeatBody = z.infer<typeof SeatBody>;
export const StartBody = z.object(Seat).partial();

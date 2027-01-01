import { z } from "zod";
import { PAYMENT_APP_KEYS } from "./paymentApps.js";

export const SessionParams = z.object({ id: z.string().uuid() });

const Money = z.string().regex(/^\d{1,10}(\.\d{1,2})?$/, "Enter an amount in Ngultrum");
export const PaymentParams = z.object({ id: z.string().uuid(), paymentId: z.string().uuid() });
/** One payment of a bill paid in parts (D-39). `due` is what the screen said was left before it. */
export const PaymentBody = z
  .object({
    /** Made on the tablet, so a payment sent again after a lost reply counts once. */
    id: z.string().uuid(),
    amount: Money.refine((v) => Number(v) > 0, "Enter an amount above zero"),
    due: Money,
    payment_method: z.enum(["cash", "online", "other"]),
    payment_app: z.enum(PAYMENT_APP_KEYS).optional(),
  })
  .transform((b) => ({ ...b, payment_app: b.payment_method === "online" ? (b.payment_app ?? null) : null }));

/**
 * "mbob" is still accepted: a tablet running the cached older board sends it. It is stored as an
 * online payment made with the mBoB app, the same as the new board would send.
 */
export const CloseBody = z
  .object({
    /** What the screen said was left to pay. Absent from boards older than D-39. */
    due: Money.optional(),
    payment_method: z.enum(["cash", "online", "other", "mbob"]),
    payment_app: z.enum(PAYMENT_APP_KEYS).optional(),
  })
  .transform((b) =>
    b.payment_method === "mbob"
      ? { due: b.due, payment_method: "online" as const, payment_app: "mbob" as const }
      : { due: b.due, payment_method: b.payment_method, payment_app: b.payment_method === "online" ? (b.payment_app ?? null) : null },
  );

export type CloseBody = z.infer<typeof CloseBody>;

export const VoidBody = z.object({
  reason: z.string().trim().min(3).max(200).optional(),
});

export const CreditNoteBody = z.object({
  reason: z.string().trim().min(3).max(200),
});

import { z } from "zod";
import { PAYMENT_APP_KEYS } from "./paymentApps.js";

export const SessionParams = z.object({ id: z.string().uuid() });

/**
 * "mbob" is still accepted: a tablet running the cached older board sends it. It is stored as an
 * online payment made with the mBoB app, the same as the new board would send.
 */
export const CloseBody = z
  .object({
    payment_method: z.enum(["cash", "online", "other", "mbob"]),
    payment_app: z.enum(PAYMENT_APP_KEYS).optional(),
  })
  .transform((b) =>
    b.payment_method === "mbob"
      ? { payment_method: "online" as const, payment_app: "mbob" as const }
      : { payment_method: b.payment_method, payment_app: b.payment_method === "online" ? (b.payment_app ?? null) : null },
  );

export type CloseBody = z.infer<typeof CloseBody>;

export const VoidBody = z.object({
  reason: z.string().trim().min(3).max(200).optional(),
});

export const CreditNoteBody = z.object({
  reason: z.string().trim().min(3).max(200),
});

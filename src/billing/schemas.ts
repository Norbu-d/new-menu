import { z } from "zod";

export const SessionParams = z.object({ id: z.string().uuid() });

export const CloseBody = z.object({
  payment_method: z.enum(["cash", "mbob", "other"]),
});

export const VoidBody = z.object({
  reason: z.string().trim().min(3).max(200).optional(),
});

export const CreditNoteBody = z.object({
  reason: z.string().trim().min(3).max(200),
});

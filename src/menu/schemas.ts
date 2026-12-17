import { z } from "zod";

export const MenuParams = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,59}$/),
  token: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
});
export type MenuParams = z.infer<typeof MenuParams>;

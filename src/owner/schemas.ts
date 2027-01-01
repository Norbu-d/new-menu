import { z } from "zod";

const Price = z.union([z.number(), z.string()]).transform((v, ctx) => {
  const s = String(v).trim();
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(s) || Number(s) <= 0) {
    ctx.addIssue({ code: "custom", message: "Price must be a positive amount, e.g. 180 or 180.50" });
    return z.NEVER;
  }
  return s;
});
const Rate = z.union([z.number(), z.string()]).transform((v, ctx) => {
  const s = String(v).trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s) || Number(s) > 100) {
    ctx.addIssue({ code: "custom", message: "Rate must be a percentage between 0 and 100" });
    return z.NEVER;
  }
  return s;
});

export const IdParams = z.object({ id: z.string().uuid() });

export const OrdersQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional(),
  status: z.enum(["pending", "preparing", "served", "cancelled"]).optional(),
});

export const MenuItemCreate = z.object({
  name: z.string().trim().min(1).max(80),
  name_dzongkha: z.string().trim().max(80).nullable().optional(),
  description: z.string().trim().max(200).transform((v) => v || null).nullable().optional(),
  price: Price,
  category: z.string().trim().min(1).max(40),
  sort_order: z.number().int().min(0).max(100000).optional(),
  is_veg: z.boolean().optional(),
  tax_code: z.string().trim().max(20).nullable().optional(),
  is_exempt: z.boolean().optional(),
  available: z.boolean().optional(),
});
export const MenuItemUpdate = MenuItemCreate.partial();

/** `set`: a fresh count, or null to stop counting. `add`: a delivery, added to whatever is left by now. */
export const StockChangeBody = z.union([
  z.strictObject({ set: z.number().int().min(0).max(100_000).nullable() }),
  z.strictObject({ add: z.number().int().min(1).max(100_000) }),
]);

export const TableCreate = z.object({ label: z.string().trim().min(1).max(20) });
export const TableUpdate = z.object({ label: z.string().trim().min(1).max(20).optional(), active: z.boolean().optional() });

export const PasswordChange = z.object({
  current_password: z.string().min(1).max(256),
  new_password: z.string().min(8, "Use at least 8 characters.").max(256),
});

export const StaffPinChange = z.object({ pin: z.string().regex(/^\d{4,8}$/, "The PIN must be 4 to 8 digits.") });

export const ShopUpdate = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  tin: z.string().trim().min(3).max(30).nullable().optional(),
  gst_registered: z.boolean().optional(),
  prices_include_gst: z.boolean().optional(),
  drinks_first: z.boolean().optional(),
  gst_rate: Rate.optional(),
  service_charge_rate: Rate.optional(),
  business_day_cutoff: z.number().int().min(0).max(720).optional(),
  invoice_prefix: z.string().trim().regex(/^[A-Z0-9]{1,8}$/, "1-8 capital letters or digits").optional(),
  // Sink tier destination. NOT the tier itself: that is what the shop pays for, set by the operator.
  sink_kind: z.enum(["telegram"]).nullable().optional(),
  sink_target: z
    .string()
    .trim()
    .regex(/^-?\d{1,20}$|^@[A-Za-z0-9_]{5,32}$/, "a Telegram chat id like -1001234567890, or @channelname")
    .nullable()
    .optional(),
});

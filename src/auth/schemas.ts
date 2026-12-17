import { z } from "zod";

export const OwnerLoginBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(256),
});

export const PinLoginBody = z.object({
  pin: z.string().regex(/^\d{4,8}$/, "PIN must be 4-8 digits"),
});

export const RegisterDeviceBody = z.object({
  label: z.string().trim().min(1).max(60),
});

export const DeviceIdParams = z.object({
  id: z.string().uuid(),
});

import type { FastifyInstance } from "fastify";
import { pickupGuestRoutes } from "./guest.js";
import { pickupOwnerRoutes } from "./owner.js";
import { pushRoutes } from "./push-routes.js";
import { pickupScreenRoutes } from "./screen.js";
import { pickupStaffRoutes } from "./staff.js";

/** Pickup orders (Phase 13, D-33). Everything here answers "not found" for a shop without pickup. */
export async function pickupRoutes(app: FastifyInstance): Promise<void> {
  await app.register(pickupGuestRoutes);
  await app.register(pickupScreenRoutes);
  await app.register(pickupStaffRoutes);
  await app.register(pickupOwnerRoutes);
  await app.register(pushRoutes);
}

import type { FastifyInstance } from "fastify";
import { serveStatic } from "../lib/static.js";
import { adminAuthRoutes } from "./auth.js";
import { adminShopRoutes } from "./shops.js";

/** Super admin page (Phase 11): API under /admin/api, screens in public/admin. */
export async function adminRoutes(app: FastifyInstance): Promise<void> {
  await app.register(adminAuthRoutes);
  await app.register(adminShopRoutes);
  serveStatic(app, "/admin", ["index.html", "app.js", "app.css"]);
}

import type { FastifyInstance } from "fastify";
import { serveStatic } from "../lib/static.js";
import { fraudRoutes } from "../reports/fraud.js";
import { reconcileRoutes } from "../reports/reconcile.js";
import { dashboardRoutes } from "./dashboard.js";
import { ownerMenuRoutes } from "./menu.js";
import { ownerOrderRoutes } from "./orders.js";
import { settingsRoutes } from "./settings.js";
import { accountRoutes } from "./account.js";
import { ownerTableRoutes } from "./tables.js";

/** Everything under /owner/* (API: requireOwner on every route; UI: public/owner). */
export async function ownerRoutes(app: FastifyInstance): Promise<void> {
  await app.register(dashboardRoutes);
  await app.register(reconcileRoutes);
  await app.register(fraudRoutes);
  await app.register(ownerOrderRoutes);
  await app.register(ownerMenuRoutes);
  await app.register(ownerTableRoutes);
  await app.register(settingsRoutes);
  await app.register(accountRoutes);
  serveStatic(app, "/owner", ["index.html", "app.js", "pickup.js", "app.css"]);
}

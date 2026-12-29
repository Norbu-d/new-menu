import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler, RouteOptions } from "fastify";
import type { ShopTier } from "@prisma/client";
import { authOf } from "../auth/guard.js";
import { withTenant } from "../db/tenant.js";
import { AppError } from "../lib/errors.js";

/**
 * Every /owner and /staff route is FULL-TIER ONLY unless listed here. Allow-list, not deny-list, so a
 * new report or board route is gated by default instead of by remembering to. Lite tiers keep what
 * they need to run a menu: the UI shells, menu, tables/QR, shop settings and the owner account. tests/tiers.test.ts pins
 * the exact gated set. A gated route with no auth guard fails at boot (see registerTierGate).
 */
export const LITE_TIER_OK: RegExp[] = [
  /^\/(owner|staff)\/?$/, // UI shells: they explain the plan instead of erroring
  /^\/(owner|staff)\/[\w-]+\.(html|js|css|svg|png|webmanifest)$/, // static shell files
  /^\/owner\/(menu|tables|shop|account)(\/|$)/, // account: every plan can change its password
  /^\/staff\/events$/, // needs a ticket, and tickets come only from a gated route
];

export const isFullTierOnly = (url: string) => /^\/(owner|staff)(\/|$)/.test(url) && !LITE_TIER_OK.some((re) => re.test(url));

export const UPGRADE_MESSAGE =
  "Revenue, cancellations and the order board need the Full plan: orders are not stored on your current plan.";

export async function shopTier(shopId: string): Promise<ShopTier> {
  const s = await withTenant(shopId, (tx) => tx.shop.findUnique({ where: { id: shopId }, select: { tier: true } }));
  if (!s) throw new AppError("NOT_FOUND", 404, "Shop not found");
  return s.tier;
}

/** Runs AFTER the route's own auth guard (appended), so authOf() is the verified shop. */
export async function requireFullTier(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if ((await shopTier(authOf(req).shop_id)) !== "full") throw new AppError("UPGRADE_REQUIRED", 403, UPGRADE_MESSAGE);
}

/** Register BEFORE any route plugin. */
export function registerTierGate(app: FastifyInstance): void {
  app.addHook("onRoute", (route: RouteOptions) => {
    if (!isFullTierOnly(route.url)) return;
    const existing = route.preHandler ? [route.preHandler].flat() : [];
    if (existing.length === 0) throw new Error(`tier-gated route without an auth guard: ${route.url}`);
    route.preHandler = [...existing, requireFullTier as preHandlerHookHandler];
  });
}

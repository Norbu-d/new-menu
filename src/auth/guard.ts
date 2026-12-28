import type { FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "../db/client.js";
import { withTenant } from "../db/tenant.js";
import { AppError, forbidden, unauthorized } from "../lib/errors.js";
import { verifyAccessToken, type AccessClaims } from "./tokens.js";

export type AuthContext = {
  user_id: string;
  shop_id: string; // the ONLY shop_id handlers may use
  role: "owner" | "worker";
  device_id: string | null;
};

declare module "fastify" {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

function authenticate(req: FastifyRequest): AccessClaims {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) throw unauthorized();
  const claims = verifyAccessToken(header.slice(7).trim());
  if (!claims) throw new AppError("TOKEN_INVALID", 401, "Access token invalid or expired");
  return claims;
}

function attach(req: FastifyRequest, c: AccessClaims): void {
  req.auth = { user_id: c.sub, shop_id: c.shop_id, role: c.role, device_id: c.device_id };
  req.log = req.log.child({ shop_id: c.shop_id, user_id: c.sub });
}

export const PAUSED_MESSAGE = "This restaurant's account is paused. Please contact us to switch it back on.";

/** Paused (shops.status = suspended) from the super admin page. Read each time, so it bites at once. */
async function assertNotPaused(shopId: string): Promise<void> {
  const s = await prisma.shop.findUnique({ where: { id: shopId }, select: { status: true } });
  if (!s || s.status === "suspended") throw new AppError("SHOP_SUSPENDED", 403, PAUSED_MESSAGE);
}

/** Owner-only routes (dashboard, devices, settings). */
export async function requireOwner(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const c = authenticate(req);
  if (c.role !== "owner") throw forbidden("Owner access required");
  await assertNotPaused(c.shop_id);
  attach(req, c);
}

/**
 * Staff routes (order board). Owners pass too. A worker token is only honoured while its device is
 * still registered and not revoked, so revoking a tablet cuts it off immediately, not in 15 minutes.
 */
export async function requireStaff(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  await staffAuth(req, false);
}

/**
 * For the few routes staff need to finish what is already open while the shop is paused: see the board,
 * serve or cancel, take a dish off, print, close or void a bill, declare the cash. Nothing that sells
 * more. The owner is locked out of these too. Any staff route not marked with this stops when paused.
 */
export async function requireStaffEvenPaused(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  await staffAuth(req, true);
}

async function staffAuth(req: FastifyRequest, evenPaused: boolean): Promise<void> {
  const c = authenticate(req);
  if (!evenPaused || c.role === "owner") await assertNotPaused(c.shop_id);
  if (c.role === "worker") {
    if (!c.device_id) throw unauthorized();
    const deviceId = c.device_id;
    const ok = await withTenant(c.shop_id, async (tx) => {
      const d = await tx.device.findUnique({ where: { id: deviceId }, select: { revoked_at: true } });
      return !!d && !d.revoked_at;
    });
    if (!ok) throw new AppError("DEVICE_REVOKED", 401, "This device is no longer registered");
  }
  attach(req, c);
}

/** For handlers: the verified context, or a 500 if a route forgot its guard (a bug, fail closed). */
export function authOf(req: FastifyRequest): AuthContext {
  if (!req.auth) throw new AppError("GUARD_MISSING", 500, "Something went wrong");
  return req.auth;
}

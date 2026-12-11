import type { FastifyReply, FastifyRequest } from "fastify";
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

/** Owner-only routes (dashboard, devices, settings). */
export async function requireOwner(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const c = authenticate(req);
  if (c.role !== "owner") throw forbidden("Owner access required");
  attach(req, c);
}

/**
 * Staff routes (order board). Owners pass too. A worker token is only honoured while its device is
 * still registered and not revoked, so revoking a tablet cuts it off immediately, not in 15 minutes.
 */
export async function requireStaff(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const c = authenticate(req);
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

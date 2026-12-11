import type { FastifyInstance } from "fastify";
import { deviceRoutes } from "./device.js";
import { authOf, requireStaff } from "./guard.js";
import { ownerRoutes } from "./owner.js";
import { pinRoutes } from "./pin.js";
import {
  DEVICE_COOKIE,
  REFRESH_COOKIE,
  clearRefreshCookie,
  readSignedCookie,
  refreshRejected,
  revokeFamily,
  rotateSession,
  sendIssued,
} from "./sessions.js";

export async function authRoutes(app: FastifyInstance): Promise<void> {
  await app.register(ownerRoutes);
  await app.register(pinRoutes);
  await app.register(deviceRoutes);

  /** Rotate the refresh cookie and mint a new 15-minute access token. */
  app.post("/auth/refresh", async (req, reply) => {
    const result = await rotateSession(readSignedCookie(req, REFRESH_COOKIE), readSignedCookie(req, DEVICE_COOKIE));
    if (!result.ok) {
      if (result.reuse) req.log.warn("refresh token reuse detected, session family revoked");
      else req.log.info({ reason: result.reason }, "refresh rejected");
      clearRefreshCookie(reply);
      throw refreshRejected();
    }
    return sendIssued(reply, result.issued);
  });

  app.post("/auth/logout", async (req, reply) => {
    await revokeFamily(readSignedCookie(req, REFRESH_COOKIE));
    clearRefreshCookie(reply);
    return reply.status(204).send();
  });

  /** Who am I: lets the PWA check a stored access token. */
  app.get("/auth/me", { preHandler: requireStaff }, async (req) => {
    const { user_id, shop_id, role, device_id } = authOf(req);
    return { user_id, shop_id, role, device_id };
  });
}

import type { FastifyInstance } from "fastify";
import { authOf, requireOwner } from "../auth/guard.js";
import { hashSecret, verifySecret } from "../auth/hash.js";
import { issueSession, sendIssued } from "../auth/sessions.js";
import { withTenant } from "../db/tenant.js";
import { AppError } from "../lib/errors.js";
import { RateLimiter } from "../lib/ratelimit.js";
import { weakPin } from "../onboard/newShop.js";
import { PasswordChange, StaffPinChange } from "./schemas.js";

// A stolen access token must not become a password-guessing oracle: 5 tries per owner per 15 minutes.
const passwordTries = new RateLimiter(5, 15 * 60_000);
export const resetAccountLimits = () => passwordTries.reset();

/**
 * The owner's own login and the shop's staff PIN. Both start as the values handed over at onboarding
 * (src/onboard), so owners must be able to replace them without asking the operator.
 */
export async function accountRoutes(app: FastifyInstance): Promise<void> {
  /**
   * New password: needs the current one. Revokes every refresh session and issues a fresh one for this
   * browser; other browsers drop out when their access token expires (ACCESS_TTL_SECONDS, 15 min).
   */
  app.post("/owner/account/password", { preHandler: requireOwner }, async (req, reply) => {
    const { shop_id, user_id } = authOf(req);
    const b = PasswordChange.parse(req.body);
    if (!passwordTries.hit(user_id)) throw new AppError("RATE_LIMITED", 429, "Too many tries. Wait 15 minutes and try again.");
    const owner = await withTenant(shop_id, (tx) => tx.user.findUniqueOrThrow({ where: { shop_id_id: { shop_id, id: user_id } } }));
    if (!(await verifySecret(owner.password_hash, b.current_password))) {
      req.log.info("password change: wrong current password");
      throw new AppError("WRONG_PASSWORD", 400, "The current password is not right.");
    }
    if (b.current_password === b.new_password) throw new AppError("SAME_PASSWORD", 400, "Choose a password different from the current one.");
    const hash = await hashSecret(b.new_password);
    const issued = await withTenant(shop_id, async (tx) => {
      await tx.user.update({ where: { shop_id_id: { shop_id, id: user_id } }, data: { password_hash: hash } });
      await tx.authSession.updateMany({ where: { shop_id, user_id, revoked_at: null }, data: { revoked_at: new Date() } });
      return issueSession(tx, { shop_id, user_id, role: "owner", device_id: null });
    });
    req.log.info("owner password changed; other sessions signed out");
    return sendIssued(reply, issued);
  });

  /** New staff PIN for the shop. Tablet sessions are revoked, so each locks at its next refresh (max 15 min). */
  app.post("/owner/account/staff-pin", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    const b = StaffPinChange.parse(req.body);
    if (weakPin(b.pin)) throw new AppError("WEAK_PIN", 400, "That PIN is too easy to guess. Avoid repeats like 1111 and runs like 1234.");
    const hash = await hashSecret(b.pin);
    const tablets = await withTenant(shop_id, async (tx) => {
      const workers = await tx.user.findMany({ where: { shop_id, role: "worker" }, select: { id: true } });
      if (workers.length === 0) await tx.user.create({ data: { shop_id, role: "worker", pin_hash: hash, name: "Counter Staff" } });
      else await tx.user.updateMany({ where: { shop_id, role: "worker" }, data: { pin_hash: hash, active: true } });
      const ended = await tx.authSession.updateMany({
        where: { shop_id, user_id: { in: workers.map((w) => w.id) }, revoked_at: null },
        data: { revoked_at: new Date() },
      });
      return ended.count;
    });
    req.log.info({ sessions_ended: tablets }, "staff PIN changed");
    return { ok: true };
  });
}

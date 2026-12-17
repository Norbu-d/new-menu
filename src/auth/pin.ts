import type { FastifyInstance } from "fastify";
import { withTenant } from "../db/tenant.js";
import { AppError } from "../lib/errors.js";
import { safeEqualHex, sha256, verifySecret } from "./hash.js";
import { PinLoginBody } from "./schemas.js";
import { DEVICE_COOKIE, issueSession, readSignedCookie, sendIssued, type Issued } from "./sessions.js";
import { unpackCredential } from "./tokens.js";

export const MAX_PIN_ATTEMPTS = 5;
export const LOCK_MS = 15 * 60 * 1000;

type PinOutcome =
  | { kind: "ok"; issued: Issued }
  | { kind: "bad_device" }
  | { kind: "revoked" }
  | { kind: "locked"; until: Date }
  | { kind: "bad_pin"; attempts: number; lockedUntil: Date | null };

/**
 * Staff PIN login. The PIN alone is not a credential (D-07): it is only checked on a registered,
 * non-revoked device, and 5 failures lock that device for 15 minutes.
 */
export async function pinRoutes(app: FastifyInstance): Promise<void> {
  app.post("/auth/staff/pin", async (req, reply) => {
    const { pin } = PinLoginBody.parse(req.body);
    const dev = unpackCredential(readSignedCookie(req, DEVICE_COOKIE));
    if (!dev) throw new AppError("DEVICE_NOT_REGISTERED", 401, "This device is not registered. Ask the owner.");

    // Every branch returns rather than throws so the attempt counter commits.
    const outcome = await withTenant(dev.shopId, async (tx): Promise<PinOutcome> => {
      // Row lock serialises concurrent attempts on one device so the counter cannot be raced.
      await tx.$queryRaw`SELECT id FROM devices WHERE id = ${dev.rowId}::uuid FOR UPDATE`;
      const d = await tx.device.findUnique({ where: { id: dev.rowId } });
      if (!d || !safeEqualHex(d.device_secret_hash, sha256(dev.secret))) return { kind: "bad_device" };
      if (d.revoked_at) return { kind: "revoked" };
      const now = new Date();
      if (d.locked_until && d.locked_until > now) return { kind: "locked", until: d.locked_until };

      const workers = await tx.user.findMany({
        where: { role: "worker", active: true, pin_hash: { not: null } },
        select: { id: true, pin_hash: true },
      });
      let matched: string | null = null;
      for (const w of workers) {
        if (await verifySecret(w.pin_hash, pin)) {
          matched = w.id;
          break;
        }
      }

      if (!matched) {
        const attempts = d.failed_pin_attempts + 1;
        const lock = attempts >= MAX_PIN_ATTEMPTS;
        const lockedUntil = lock ? new Date(now.getTime() + LOCK_MS) : null;
        await tx.device.update({
          where: { id: d.id },
          data: { failed_pin_attempts: lock ? 0 : attempts, locked_until: lockedUntil },
        });
        return { kind: "bad_pin", attempts, lockedUntil };
      }

      await tx.device.update({
        where: { id: d.id },
        data: { failed_pin_attempts: 0, locked_until: null, last_seen_at: now },
      });
      const issued = await issueSession(tx, { shop_id: d.shop_id, user_id: matched, role: "worker", device_id: d.id });
      return { kind: "ok", issued };
    }, { timeout: 15_000 });

    const log = req.log.child({ shop_id: dev.shopId, device_id: dev.rowId });
    switch (outcome.kind) {
      case "ok":
        log.info("staff pin login");
        return sendIssued(reply, outcome.issued);
      case "bad_device":
        log.warn("pin login with unknown device credential");
        throw new AppError("DEVICE_NOT_REGISTERED", 401, "This device is not registered. Ask the owner.");
      case "revoked":
        log.warn("pin login on revoked device");
        throw new AppError("DEVICE_REVOKED", 403, "This device has been removed by the owner.");
      case "locked":
        log.warn({ locked_until: outcome.until }, "pin login while locked");
        throw new AppError("DEVICE_LOCKED", 423, `Too many wrong PINs. Try again after ${outcome.until.toISOString()}.`);
      case "bad_pin":
        log.warn({ attempts: outcome.attempts, locked: !!outcome.lockedUntil }, "pin login failed");
        if (outcome.lockedUntil) {
          throw new AppError("DEVICE_LOCKED", 423, "Too many wrong PINs. This device is locked for 15 minutes.");
        }
        throw new AppError("INVALID_PIN", 401, "Wrong PIN");
    }
  });
}

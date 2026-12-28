import { randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Tx } from "../db/tenant.js";
import { withTenant } from "../db/tenant.js";
import { unauthorized } from "../lib/errors.js";
import { randomSecret, safeEqualHex, sha256 } from "./hash.js";
import { packCredential, signAccessToken, unpackCredential, ACCESS_TTL_SECONDS } from "./tokens.js";

export const REFRESH_COOKIE = "rt";
export const DEVICE_COOKIE = "dv";

const DAY = 24 * 3600 * 1000;
const REFRESH_TTL_MS = { owner: 30 * DAY, worker: 12 * 3600 * 1000 } as const; // worker: one shift
const DEVICE_COOKIE_MAX_AGE_S = 365 * 24 * 3600;

type Role = "owner" | "worker";

const cookieBase = {
  httpOnly: true,
  secure: "auto" as const, // Secure whenever the request is HTTPS (Caddy sets X-Forwarded-Proto)
  sameSite: "lax" as const,
  path: "/auth",
  signed: true,
};

export function readSignedCookie(req: FastifyRequest, name: string): string | undefined {
  const raw = req.cookies[name];
  if (!raw) return undefined;
  const res = req.unsignCookie(raw);
  return res.valid && res.value ? res.value : undefined;
}

export function setRefreshCookie(reply: FastifyReply, value: string, role: Role): void {
  reply.setCookie(REFRESH_COOKIE, value, { ...cookieBase, maxAge: Math.floor(REFRESH_TTL_MS[role] / 1000) });
}
export function clearRefreshCookie(reply: FastifyReply): void {
  reply.clearCookie(REFRESH_COOKIE, { path: "/auth" });
}
export function setDeviceCookie(reply: FastifyReply, value: string): void {
  reply.setCookie(DEVICE_COOKIE, value, { ...cookieBase, maxAge: DEVICE_COOKIE_MAX_AGE_S });
}

export type Issued = { accessToken: string; refreshCookie: string; expiresIn: number; role: Role };

/** Create a new refresh session row (optionally continuing a family) and mint an access token. */
export async function issueSession(
  tx: Tx,
  a: { shop_id: string; user_id: string; role: Role; device_id: string | null; family_id?: string },
): Promise<Issued> {
  const secret = randomSecret();
  const row = await tx.authSession.create({
    data: {
      shop_id: a.shop_id,
      user_id: a.user_id,
      device_id: a.device_id,
      family_id: a.family_id ?? randomUUID(),
      token_hash: sha256(secret),
      expires_at: new Date(Date.now() + REFRESH_TTL_MS[a.role]),
    },
  });
  return {
    accessToken: signAccessToken({ sub: a.user_id, shop_id: a.shop_id, role: a.role, device_id: a.device_id }),
    refreshCookie: packCredential(a.shop_id, row.id, secret),
    expiresIn: ACCESS_TTL_SECONDS,
    role: a.role,
  };
}

type RotateResult = { ok: true; issued: Issued } | { ok: false; reason: string; reuse?: boolean };

/**
 * Exchange a refresh credential for a new one (rotation). Presenting an already-rotated token means
 * it was stolen or replayed: revoke the whole family. Worker sessions also need the same, non-revoked
 * device cookie they were issued on.
 */
export async function rotateSession(refreshValue: string | undefined, deviceValue: string | undefined): Promise<RotateResult> {
  const cred = unpackCredential(refreshValue);
  if (!cred) return { ok: false, reason: "missing_or_malformed" };

  // Decisions are returned, not thrown, so revocations commit before we reject.
  return withTenant(cred.shopId, async (tx): Promise<RotateResult> => {
    const s = await tx.authSession.findUnique({
      where: { id: cred.rowId },
      include: { user: true, device: true, shop: { select: { status: true } } },
    });
    if (!s || !safeEqualHex(s.token_hash, sha256(cred.secret))) return { ok: false, reason: "unknown" };
    if (s.revoked_at) return { ok: false, reason: "revoked" };
    if (s.rotated_at) {
      await tx.authSession.updateMany({
        where: { family_id: s.family_id, revoked_at: null },
        data: { revoked_at: new Date() },
      });
      return { ok: false, reason: "reuse_detected", reuse: true };
    }
    if (s.expires_at <= new Date()) return { ok: false, reason: "expired" };
    if (!s.user.active) return { ok: false, reason: "user_inactive" };
    // Paused: the owner is out. Staff stay in, to finish and print the bills already open.
    if (s.user.role === "owner" && s.shop.status === "suspended") return { ok: false, reason: "shop_suspended" };

    if (s.user.role === "worker") {
      const dev = unpackCredential(deviceValue);
      if (!s.device || s.device.revoked_at || !dev || dev.rowId !== s.device.id) {
        return { ok: false, reason: "device_mismatch_or_revoked" };
      }
      if (!safeEqualHex(s.device.device_secret_hash, sha256(dev.secret))) {
        return { ok: false, reason: "device_mismatch_or_revoked" };
      }
    }

    await tx.authSession.update({ where: { id: s.id }, data: { rotated_at: new Date() } });
    const issued = await issueSession(tx, {
      shop_id: s.shop_id,
      user_id: s.user_id,
      role: s.user.role,
      device_id: s.device_id,
      family_id: s.family_id,
    });
    return { ok: true, issued };
  });
}

/** Logout: revoke the presented session's whole family. Silent on bad input. */
export async function revokeFamily(refreshValue: string | undefined): Promise<void> {
  const cred = unpackCredential(refreshValue);
  if (!cred) return;
  await withTenant(cred.shopId, async (tx) => {
    const s = await tx.authSession.findUnique({ where: { id: cred.rowId } });
    if (!s || !safeEqualHex(s.token_hash, sha256(cred.secret))) return;
    await tx.authSession.updateMany({ where: { family_id: s.family_id, revoked_at: null }, data: { revoked_at: new Date() } });
  });
}

export function sendIssued(reply: FastifyReply, issued: Issued) {
  setRefreshCookie(reply, issued.refreshCookie, issued.role);
  return { access_token: issued.accessToken, token_type: "Bearer", expires_in: issued.expiresIn, role: issued.role };
}

export const refreshRejected = () => unauthorized("Session expired, please sign in again");

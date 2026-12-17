import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { config } from "../config.js";

/** Access tokens: compact HS256 JWT, 15 minutes. Carries the ONLY trusted shop_id. */
export const ACCESS_TTL_SECONDS = 15 * 60;

const ClaimsSchema = z.object({
  sub: z.string().uuid(), // user id
  shop_id: z.string().uuid(),
  role: z.enum(["owner", "worker"]),
  device_id: z.string().uuid().nullable(),
  iat: z.number().int(),
  exp: z.number().int(),
});
export type AccessClaims = z.infer<typeof ClaimsSchema>;

const b64url = (buf: Buffer | string) => Buffer.from(buf).toString("base64url");
const HEADER = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));

function sign(data: string): string {
  return createHmac("sha256", config.JWT_SECRET).update(data).digest("base64url");
}

export function signAccessToken(c: Omit<AccessClaims, "iat" | "exp">, now = Date.now()): string {
  const iat = Math.floor(now / 1000);
  const payload = b64url(JSON.stringify({ ...c, iat, exp: iat + ACCESS_TTL_SECONDS }));
  const body = `${HEADER}.${payload}`;
  return `${body}.${sign(body)}`;
}

/** Returns claims, or null for anything malformed, tampered or expired. Never throws. */
export function verifyAccessToken(token: string, now = Date.now()): AccessClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  if (h !== HEADER) return null; // pins alg=HS256: no "alg: none", no key confusion
  const expected = Buffer.from(sign(`${h}.${p}`));
  const given = Buffer.from(s);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const claims = ClaimsSchema.parse(JSON.parse(Buffer.from(p, "base64url").toString("utf8")));
    if (claims.exp <= Math.floor(now / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}

/**
 * Opaque credential cookies: `<shop_id>.<row_id>.<secret>`. The shop_id prefix only picks which
 * tenant to look in; the row is trusted only after its stored sha256 matches the secret.
 */
export function packCredential(shopId: string, rowId: string, secret: string): string {
  return `${shopId}.${rowId}.${secret}`;
}

const CredSchema = z.tuple([z.string().uuid(), z.string().uuid(), z.string().min(32).max(128)]);
export function unpackCredential(v: string | undefined): { shopId: string; rowId: string; secret: string } | null {
  if (!v) return null;
  const parsed = CredSchema.safeParse(v.split("."));
  if (!parsed.success) return null;
  const [shopId, rowId, secret] = parsed.data;
  return { shopId, rowId, secret };
}

/**
 * SSE tickets: EventSource cannot send an Authorization header, so the board swaps its access token
 * for a 60-second ticket that only the SSE route accepts (different `typ`, so neither token type can
 * stand in for the other). Short-lived because it travels in a query string.
 */
const TICKET_HEADER = b64url(JSON.stringify({ alg: "HS256", typ: "SSE" }));
export const TICKET_TTL_SECONDS = 60;

export function signSseTicket(c: Omit<AccessClaims, "iat" | "exp">, now = Date.now()): string {
  const iat = Math.floor(now / 1000);
  const payload = b64url(JSON.stringify({ ...c, iat, exp: iat + TICKET_TTL_SECONDS }));
  const body = `${TICKET_HEADER}.${payload}`;
  return `${body}.${sign(body)}`;
}

export function verifySseTicket(ticket: string, now = Date.now()): AccessClaims | null {
  const parts = ticket.split(".");
  if (parts.length !== 3 || parts[0] !== TICKET_HEADER) return null;
  const [h, p, s] = parts as [string, string, string];
  const expected = Buffer.from(sign(`${h}.${p}`));
  const given = Buffer.from(s);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const claims = ClaimsSchema.parse(JSON.parse(Buffer.from(p, "base64url").toString("utf8")));
    return claims.exp > Math.floor(now / 1000) ? claims : null;
  } catch {
    return null;
  }
}

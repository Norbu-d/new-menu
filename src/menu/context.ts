import { randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Shop, Table } from "@prisma/client";
import { prisma } from "../db/client.js";
import { withTenant } from "../db/tenant.js";

export const CUSTOMER_COOKIE = "cid";

/**
 * Anonymous customer device id: signed, httpOnly, no phone number, no account. It exists only so
 * rate limits key on (table, device) rather than IP (D-06).
 */
export function ensureCustomerId(req: FastifyRequest, reply: FastifyReply): string {
  const existing = readCustomerId(req);
  if (existing) return existing;
  const id = randomUUID();
  reply.setCookie(CUSTOMER_COOKIE, id, {
    httpOnly: true,
    secure: "auto",
    sameSite: "lax",
    path: "/",
    signed: true,
    maxAge: 365 * 24 * 3600,
  });
  return id;
}

export function readCustomerId(req: FastifyRequest): string | null {
  const raw = req.cookies[CUSTOMER_COOKIE];
  if (!raw) return null;
  const res = req.unsignCookie(raw);
  return res.valid && res.value && /^[0-9a-f-]{36}$/.test(res.value) ? res.value : null;
}

/**
 * Shops are the tenant root and their public fields are readable without a tenant context (RLS
 * policy shops_read), which is how a menu URL's slug becomes a trusted shop_id.
 */
export function findShopBySlug(slug: string): Promise<Shop | null> {
  return prisma.shop.findUnique({ where: { slug } });
}

/** Active table for a token, inside the shop's tenant context. Reprinting a QR replaces the token
 *  (and bumps token_version), so an old printout simply no longer matches. */
export function findActiveTable(shopId: string, token: string): Promise<Table | null> {
  return withTenant(shopId, async (tx) => {
    const t = await tx.table.findUnique({ where: { shop_id_token: { shop_id: shopId, token } } });
    return t && t.active ? t : null;
  });
}

import type { Prisma } from "@prisma/client";
import { prisma } from "./client.js";
import { AppError } from "../lib/errors.js";

export type Tx = Prisma.TransactionClient;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Run `fn` inside one transaction with `app.shop_id` set for that transaction only, so Postgres RLS
 * scopes every query to the shop. This is the ONLY way to touch shop data (docs/architecture.md).
 *
 * set_config(..., true) is SET LOCAL: it dies with the transaction, so a pooled connection can never
 * carry one request's shop_id into the next (the pgBouncer trap, phase-2 gotchas).
 *
 * `shopId` must come from a verified token or a server-side lookup, never from client input.
 */
export async function withTenant<T>(
  shopId: string,
  fn: (tx: Tx) => Promise<T>,
  opts?: { timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel },
): Promise<T> {
  if (!UUID_RE.test(shopId)) {
    throw new AppError("INVALID_TENANT", 500, "Invalid tenant context");
  }
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.shop_id', ${shopId}, true)`;
      return fn(tx);
    },
    // maxWait: how long to queue for a free pooled connection. Prisma's default of 2 s made guests see
    // errors when 20 orders arrived at once on a slow database; waiting is better than failing.
    { maxWait: 20_000, timeout: opts?.timeout ?? 10_000, isolationLevel: opts?.isolationLevel },
  );
}

export const isUuid = (v: string): boolean => UUID_RE.test(v);

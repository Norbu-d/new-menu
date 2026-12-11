import { PrismaClient } from "@prisma/client";

/**
 * Single Prisma client for the whole process. Tenant-scoped queries must still go through
 * `withTenant` (src/db/tenant.ts, Phase 2) so RLS sees the right app.shop_id.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma: PrismaClient =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "test" ? [] : process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

// Reuse across tsx watch reloads in development so we do not exhaust connections.
if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

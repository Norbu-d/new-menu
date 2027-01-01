import Fastify, { LogController, type FastifyInstance, type RouteOptions } from "fastify";
import cookie from "@fastify/cookie";
import { authRoutes } from "./auth/index.js";
import { menuRoutes } from "./menu/public.js";
import { photoRoutes } from "./menu/photos.js";
import { imageRoutes } from "./media/images.js";
import { orderRoutes } from "./orders/create.js";
import { statusRoutes } from "./orders/status.js";
import { drinksFirstRoutes } from "./orders/drinksFirst.js";
import { sseRoutes } from "./events/sse.js";
import { boardRoutes } from "./staff/board.js";
import { lineRoutes } from "./staff/lines.js";
import { counterRoutes } from "./staff/counter.js";
import { staffMenuRoutes } from "./staff/menu.js";
import { staffShopRoutes } from "./staff/shop.js";
import { staffUiRoutes } from "./staff/ui.js";
import { billingRoutes } from "./billing/session.js";
import { splitRoutes } from "./billing/split.js";
import { paymentRoutes } from "./billing/payments.js";
import { ownerRoutes } from "./owner/index.js";
import { adminRoutes } from "./admin/index.js";
import { phoneRoutes } from "./phone/routes.js";
import { pickupRoutes } from "./pickup/index.js";
import { registerSearchPrivacy, siteRoutes } from "./site/index.js";
import { registerTierGate } from "./tiers/gate.js";
import { randomUUID } from "node:crypto";
import { config, isProd } from "./config.js";
import { prisma } from "./db/client.js";
import { errorHandler, notFoundHandler } from "./lib/errors.js";

export type ServerOptions = { sse?: { maxStreamMs?: number }; onRoute?: (r: RouteOptions) => void };

export async function buildServer(opts: ServerOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.NODE_ENV === "test" ? "silent" : isProd ? "info" : "debug",
      // Never log credentials. Tokens and PINs travel in these places.
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers.cookie",
          'res.headers["set-cookie"]',
          "*.pin",
          "*.password",
          "*.token",
        ],
        censor: "[redacted]",
      },
    },
    genReqId: (req) => {
      const incoming = req.headers["x-request-id"];
      return typeof incoming === "string" && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    },
    logController: new LogController({ requestIdLogLabel: "request_id" }),
    trustProxy: true, // behind Caddy in production
    bodyLimit: 64 * 1024,
  });

  registerTierGate(app); // before any route, so every full-tier-only route gets its gate
  registerSearchPrivacy(app);
  if (opts.onRoute) app.addHook("onRoute", opts.onRoute);
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  await app.register(cookie, { secret: config.COOKIE_SECRET });
  await app.register(authRoutes);
  await app.register(menuRoutes);
  await app.register(photoRoutes);
  await app.register(imageRoutes);
  await app.register(orderRoutes);
  await app.register(statusRoutes);
  await app.register(drinksFirstRoutes);
  await app.register(boardRoutes);
  await app.register(lineRoutes);
  await app.register(staffMenuRoutes);
  await app.register(staffShopRoutes);
  await app.register(counterRoutes);
  await app.register(sseRoutes, opts.sse ?? {});
  await app.register(staffUiRoutes);
  await app.register(billingRoutes);
  await app.register(splitRoutes);
  await app.register(paymentRoutes);
  await app.register(ownerRoutes);
  await app.register(adminRoutes);
  await app.register(pickupRoutes);
  await app.register(phoneRoutes);
  await app.register(siteRoutes);

  // Liveness only: no database query. Render calls its health check path every few seconds, so a
  // database query here would keep the Neon compute awake around the clock and use up its free
  // hours (D-28). /health below still checks the database, for people and deploy checks.
  app.get("/health/live", async () => ({ status: "ok" }));

  app.get("/health", async (_req, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return { status: "ok", db: "ok", time: new Date().toISOString() };
    } catch {
      return reply.status(503).send({ status: "degraded", db: "down", time: new Date().toISOString() });
    }
  });

  return app;
}

async function main(): Promise<void> {
  const app = await buildServer();

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "shutting down");
    await app.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ port: config.PORT, host: config.HOST });
}

// Only start listening when run directly, so tests can import buildServer().
const entry = process.argv[1] ?? "";
if (entry.endsWith("server.ts") || entry.endsWith("server.js")) {
  main().catch((err) => {
    process.stderr.write(`Fatal: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}

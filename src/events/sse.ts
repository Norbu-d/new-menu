import type { FastifyInstance } from "fastify";
import { authOf, requireStaffEvenPaused } from "../auth/guard.js";
import { signSseTicket, verifySseTicket } from "../auth/tokens.js";
import { withTenant } from "../db/tenant.js";
import { AppError } from "../lib/errors.js";
import { sharedSnapshot, type Snapshot } from "../staff/snapshot.js";
import { SseQuery } from "../staff/schemas.js";
import { subscribe, type ShopEvent } from "./bus.js";

const HEARTBEAT_MS = 20_000;
const DEBOUNCE_MS = 250;
/** Streams end after 15 min (the access-token lifetime) so a reconnect re-proves auth. */
export const MAX_STREAM_MS = 15 * 60 * 1000;

/**
 * Per-shop live board (D-05). On connect, and after every change in the shop, the client gets a FULL
 * snapshot: no deltas to miss across a dropped 4G connection. EventSource reconnects by itself; the
 * client falls back to polling GET /staff/snapshot every 10 s if it cannot.
 * Caddy must not buffer this route (Phase 7 Caddyfile; X-Accel-Buffering is sent for other proxies).
 */
export async function sseRoutes(app: FastifyInstance, opts: { maxStreamMs?: number } = {}): Promise<void> {
  const maxStreamMs = opts.maxStreamMs ?? MAX_STREAM_MS;

  app.post("/staff/events/ticket", { preHandler: requireStaffEvenPaused }, async (req) => {
    const a = authOf(req);
    return { ticket: signSseTicket({ sub: a.user_id, shop_id: a.shop_id, role: a.role, device_id: a.device_id }) };
  });

  app.get("/staff/events", async (req, reply) => {
    const q = SseQuery.safeParse(req.query);
    const claims = q.success ? verifySseTicket(q.data.ticket) : null;
    if (!claims) throw new AppError("TICKET_INVALID", 401, "Live updates need a fresh ticket");
    const shopId = claims.shop_id;
    const deviceId = claims.device_id;
    if (claims.role === "worker") {
      const ok = deviceId
        ? await withTenant(shopId, async (tx) => {
            const d = await tx.device.findUnique({ where: { id: deviceId }, select: { revoked_at: true } });
            return !!d && !d.revoked_at;
          })
        : false;
      if (!ok) throw new AppError("DEVICE_REVOKED", 401, "This device is no longer registered");
    }

    // Listen before reading: an order placed while the first snapshot is being built must not be missed.
    let changed = false;
    let revoked = false;
    let onEvent = (e: ShopEvent) => {
      if (e.type !== "device.revoked") changed = true;
      else if (e.device_id === deviceId) revoked = true;
    };
    const unsubscribe = subscribe(shopId, (e) => onEvent(e));
    let first: Snapshot;
    try {
      first = await sharedSnapshot(shopId);
      if (revoked) throw new AppError("DEVICE_REVOKED", 401, "This device is no longer registered");
    } catch (err) {
      unsubscribe();
      throw err;
    }
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write(`retry: 3000\n\n`);

    let closed = false;
    let timer: NodeJS.Timeout | undefined;
    const send = (event: string, data: unknown) => {
      if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    send("snapshot", first);

    const pushSnapshot = () => {
      timer = undefined;
      sharedSnapshot(shopId)
        .then((s) => send("snapshot", s))
        .catch((err) => req.log.error({ err, shop_id: shopId }, "sse snapshot failed"));
    };
    onEvent = (e) => {
      if (e.type === "device.revoked") {
        if (e.device_id === deviceId) {
          send("revoked", {});
          close();
        }
        return;
      }
      timer ??= setTimeout(pushSnapshot, DEBOUNCE_MS);
    };
    if (changed) timer = setTimeout(pushSnapshot, 0);
    const heartbeat = setInterval(() => !closed && res.write(`: hb\n\n`), HEARTBEAT_MS);
    const lifetime = setTimeout(() => {
      send("reauth", {});
      close();
    }, maxStreamMs);

    function close() {
      if (closed) return;
      closed = true;
      unsubscribe();
      clearInterval(heartbeat);
      clearTimeout(lifetime);
      if (timer) clearTimeout(timer);
      res.end();
    }
    req.raw.on("close", close);
    req.log.debug({ shop_id: shopId, device_id: deviceId }, "sse connected");
  });
}

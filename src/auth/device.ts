import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { withTenant } from "../db/tenant.js";
import { publish } from "../events/bus.js";
import { conflict, notFound } from "../lib/errors.js";
import { authOf, requireOwner } from "./guard.js";
import { randomSecret, sha256 } from "./hash.js";
import { DeviceIdParams, RegisterDeviceBody } from "./schemas.js";
import { setDeviceCookie } from "./sessions.js";
import { packCredential } from "./tokens.js";

/**
 * Devices (D-07): the owner registers a counter tablet while signed in ON that tablet. The tablet
 * gets a long-lived httpOnly device cookie; staff PINs only work where that cookie is present.
 * The device list doubles as the owner's revocation / anti-fraud list.
 */
export async function deviceRoutes(app: FastifyInstance): Promise<void> {
  app.post("/auth/devices", { preHandler: requireOwner }, async (req, reply) => {
    const { shop_id } = authOf(req);
    const { label } = RegisterDeviceBody.parse(req.body);
    const secret = randomSecret();

    try {
      const device = await withTenant(shop_id, (tx) =>
        tx.device.create({
          data: { shop_id, label, device_secret_hash: sha256(secret), last_seen_at: new Date() },
          select: { id: true, label: true, created_at: true },
        }),
      );
      setDeviceCookie(reply, packCredential(shop_id, device.id, secret));
      req.log.info({ device_id: device.id }, "device registered");
      return reply.status(201).send({ device });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw conflict("A device with that name already exists");
      }
      throw err;
    }
  });

  app.get("/auth/devices", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    const devices = await withTenant(shop_id, (tx) =>
      tx.device.findMany({
        orderBy: { created_at: "desc" },
        select: { id: true, label: true, created_at: true, last_seen_at: true, revoked_at: true, locked_until: true },
      }),
    );
    return { devices };
  });

  /** Revoke: device stops working at once (guard checks it) and all its refresh sessions die. */
  app.post("/auth/devices/:id/revoke", { preHandler: requireOwner }, async (req) => {
    const { shop_id } = authOf(req);
    const { id } = DeviceIdParams.parse(req.params);
    const now = new Date();
    const device = await withTenant(shop_id, async (tx) => {
      const d = await tx.device.findUnique({ where: { id } });
      if (!d) return null;
      await tx.authSession.updateMany({ where: { device_id: id, revoked_at: null }, data: { revoked_at: now } });
      return tx.device.update({
        where: { id },
        data: { revoked_at: d.revoked_at ?? now },
        select: { id: true, label: true, revoked_at: true },
      });
    });
    if (!device) throw notFound("Device");
    publish(shop_id, { type: "device.revoked", device_id: id }); // closes its open SSE streams
    req.log.warn({ device_id: id }, "device revoked");
    return { device };
  });
}

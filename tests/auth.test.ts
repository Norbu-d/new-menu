import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildServer } from "../src/server.js";
import { prisma } from "../src/db/client.js";
import { createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";
import { MAX_PER_EMAIL, resetLoginLimits } from "../src/auth/loginLimit.js";

let app: FastifyInstance;
let S: Fixture;
let other: Fixture;

const cookieOf = (res: LightMyRequestResponse, name: string): string => {
  const c = (res.cookies as { name: string; value: string }[]).find((x) => x.name === name);
  assert.ok(c, `expected cookie ${name}`);
  return c.value;
};
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

async function ownerLogin(f: Fixture) {
  const res = await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: f.ownerEmail, password: f.ownerPassword } });
  assert.equal(res.statusCode, 200, res.body);
  return { token: res.json().access_token as string, rt: cookieOf(res, "rt") };
}

before(async () => {
  S = await createShop("2468");
  other = await createShop("1111");
  app = await buildServer();
  await app.ready();
});
after(async () => {
  await app.close();
  await dropShop(S.shopId);
  await dropShop(other.shopId);
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("owner login", () => {
  it("rejects a wrong password and an unknown email with the same error", async () => {
    const wrong = await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: S.ownerEmail, password: "nope" } });
    const unknown = await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: "ghost@test.local", password: "nope" } });
    assert.equal(wrong.statusCode, 401);
    assert.equal(unknown.statusCode, 401);
    assert.equal(wrong.json().error.code, unknown.json().error.code);
  });

  it("rejects a malformed body with VALIDATION_FAILED", async () => {
    const res = await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: "not-an-email" } });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error.code, "VALIDATION_FAILED");
  });

  it("pauses an email after 10 wrong passwords, even for the right one, without blocking other owners", async () => {
    const attempt = (email: string, password: string, ip: string) =>
      app.inject({ method: "POST", url: "/auth/owner/login", remoteAddress: ip, payload: { email, password } });
    resetLoginLimits(); // the wrong-password test above already counted one
    try {
      for (let i = 0; i < MAX_PER_EMAIL; i++) assert.equal((await attempt(S.ownerEmail, "wrong-guess", `10.0.0.${i}`)).statusCode, 401);
      const blocked = await attempt(S.ownerEmail, S.ownerPassword, "10.0.1.1");
      assert.equal(blocked.statusCode, 429);
      assert.equal(blocked.json().error.code, "TOO_MANY_ATTEMPTS");
      assert.match(blocked.json().error.message, /Try again in 15 minutes/);
      assert.equal((await attempt(other.ownerEmail, other.ownerPassword, "10.0.1.1")).statusCode, 200);
      resetLoginLimits();
      assert.equal((await attempt(S.ownerEmail, S.ownerPassword, "10.0.1.1")).statusCode, 200);
    } finally {
      resetLoginLimits();
    }
  });

  it("issues a 15-minute access token and an httpOnly refresh cookie scoped to /auth", async () => {
    const res = await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: S.ownerEmail.toUpperCase(), password: S.ownerPassword } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().expires_in, 900);
    const setCookie = String(res.headers["set-cookie"]);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Path=\/auth/);
    const me = await app.inject({ method: "GET", url: "/auth/me", headers: bearer(res.json().access_token) });
    assert.deepEqual({ shop: me.json().shop_id, role: me.json().role }, { shop: S.shopId, role: "owner" });
  });
});

describe("guards", () => {
  it("rejects missing, tampered and forged tokens", async () => {
    const { token } = await ownerLogin(S);
    assert.equal((await app.inject({ method: "GET", url: "/auth/me" })).statusCode, 401);
    const [h, p, s] = token.split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(p!, "base64url").toString()), shop_id: other.shopId }),
    ).toString("base64url");
    const forged = await app.inject({ method: "GET", url: "/auth/me", headers: bearer(`${h}.${forgedPayload}.${s}`) });
    assert.equal(forged.statusCode, 401);
    const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    assert.equal((await app.inject({ method: "GET", url: "/auth/me", headers: bearer(`${none}.${p}.`) })).statusCode, 401);
  });

  it("an owner only ever sees their own shop's devices", async () => {
    const a = await ownerLogin(S);
    const b = await ownerLogin(other);
    await app.inject({ method: "POST", url: "/auth/devices", headers: bearer(b.token), payload: { label: "Other counter" } });
    const list = await app.inject({ method: "GET", url: "/auth/devices", headers: bearer(a.token) });
    assert.ok(list.json().devices.every((d: { label: string }) => d.label !== "Other counter"));
  });
});

describe("devices + staff PIN", () => {
  let dv: string;
  let ownerToken: string;

  it("owner registers this browser as a device and gets a device cookie", async () => {
    ownerToken = (await ownerLogin(S)).token;
    const res = await app.inject({ method: "POST", url: "/auth/devices", headers: bearer(ownerToken), payload: { label: "Counter tablet" } });
    assert.equal(res.statusCode, 201, res.body);
    dv = cookieOf(res, "dv");
    const dup = await app.inject({ method: "POST", url: "/auth/devices", headers: bearer(ownerToken), payload: { label: "Counter tablet" } });
    assert.equal(dup.statusCode, 409);
  });

  it("a correct PIN without a registered device is refused", async () => {
    const res = await app.inject({ method: "POST", url: "/auth/staff/pin", payload: { pin: S.pin } });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error.code, "DEVICE_NOT_REGISTERED");
  });

  it("another shop's PIN does not work on this shop's device", async () => {
    const res = await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: other.pin } });
    assert.equal(res.statusCode, 401);
    await ownerDb.device.updateMany({ where: { shop_id: S.shopId }, data: { failed_pin_attempts: 0 } });
  });

  it("5 wrong PINs lock the device for 15 minutes, even for the right PIN", async () => {
    for (let i = 1; i <= 4; i++) {
      const r = await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: "0000" } });
      assert.equal(r.statusCode, 401, `attempt ${i}`);
    }
    const fifth = await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: "0000" } });
    assert.equal(fifth.statusCode, 423);
    const right = await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: S.pin } });
    assert.equal(right.statusCode, 423);
    const d = await ownerDb.device.findFirst({ where: { shop_id: S.shopId, label: "Counter tablet" } });
    const mins = (d!.locked_until!.getTime() - Date.now()) / 60000;
    assert.ok(mins > 14 && mins <= 15, `locked for ${mins} min`);
  });

  let workerToken: string;
  let workerRt: string;

  it("after the lock expires the right PIN works and yields a device-bound worker token", async () => {
    await ownerDb.device.updateMany({ where: { shop_id: S.shopId }, data: { locked_until: new Date(Date.now() - 1000) } });
    const res = await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: S.pin } });
    assert.equal(res.statusCode, 200, res.body);
    workerToken = res.json().access_token;
    workerRt = cookieOf(res, "rt");
    const me = await app.inject({ method: "GET", url: "/auth/me", headers: bearer(workerToken) });
    assert.equal(me.json().role, "worker");
    assert.ok(me.json().device_id);
  });

  it("a worker token cannot reach owner routes", async () => {
    const res = await app.inject({ method: "GET", url: "/auth/devices", headers: bearer(workerToken) });
    assert.equal(res.statusCode, 403);
  });

  it("a worker refresh needs the same device cookie", async () => {
    const res = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { rt: workerRt } });
    assert.equal(res.statusCode, 401);
  });

  it("revoking the device cuts the worker off immediately and kills its refresh sessions", async () => {
    const fresh = await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: S.pin } });
    const rt = cookieOf(fresh, "rt");
    const token = fresh.json().access_token;
    const list = await app.inject({ method: "GET", url: "/auth/devices", headers: bearer(ownerToken) });
    const id = list.json().devices.find((d: { label: string }) => d.label === "Counter tablet").id;
    const rev = await app.inject({ method: "POST", url: `/auth/devices/${id}/revoke`, headers: bearer(ownerToken) });
    assert.equal(rev.statusCode, 200);

    assert.equal((await app.inject({ method: "GET", url: "/auth/me", headers: bearer(token) })).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url: "/auth/refresh", cookies: { rt, dv } })).statusCode, 401);
    const pin = await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: S.pin } });
    assert.equal(pin.statusCode, 403);
  });
});

describe("refresh rotation", () => {
  it("rotates, and replaying an old token revokes the whole family", async () => {
    const { rt: rt1 } = await ownerLogin(S);
    const r2 = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { rt: rt1 } });
    assert.equal(r2.statusCode, 200, r2.body);
    const rt2 = cookieOf(r2, "rt");
    assert.notEqual(rt1, rt2);

    const replay = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { rt: rt1 } });
    assert.equal(replay.statusCode, 401);
    const afterReuse = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { rt: rt2 } });
    assert.equal(afterReuse.statusCode, 401, "legit holder is logged out too once reuse is seen");
  });

  it("logout revokes the session", async () => {
    const { rt } = await ownerLogin(S);
    assert.equal((await app.inject({ method: "POST", url: "/auth/logout", cookies: { rt } })).statusCode, 204);
    assert.equal((await app.inject({ method: "POST", url: "/auth/refresh", cookies: { rt } })).statusCode, 401);
  });

  it("an unsigned or forged refresh cookie is ignored", async () => {
    const res = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { rt: `${S.shopId}.${S.itemId}.${"x".repeat(43)}` } });
    assert.equal(res.statusCode, 401);
  });
});

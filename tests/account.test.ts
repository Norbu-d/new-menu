import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildServer } from "../src/server.js";
import { verifySecret } from "../src/auth/hash.js";
import { resetAccountLimits } from "../src/owner/account.js";
import { createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
let F: Fixture;
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const rtOf = (res: LightMyRequestResponse) => (res.cookies as { name: string; value: string }[]).find((c) => c.name === "rt")?.value;
const login = (email: string, password: string) => app.inject({ method: "POST", url: "/auth/owner/login", payload: { email, password } });
const changePw = (token: string, current_password: string, new_password: string) =>
  app.inject({ method: "POST", url: "/owner/account/password", headers: bearer(token), payload: { current_password, new_password } });

before(async () => { app = await buildServer(); F = await createShop("1357"); });
after(async () => { await dropShop(F.shopId); await app.close(); });
beforeEach(() => resetAccountLimits());

describe("owner password change", () => {
  it("needs the right current password and a different, long enough new one", async () => {
    const token = (await login(F.ownerEmail, F.ownerPassword)).json().access_token as string;
    assert.equal((await changePw(token, "wrong-password", "a-good-new-password")).json().error.code, "WRONG_PASSWORD");
    assert.equal((await changePw(token, F.ownerPassword, F.ownerPassword)).json().error.code, "SAME_PASSWORD");
    assert.equal((await changePw(token, F.ownerPassword, "short")).statusCode, 400);
    assert.equal((await app.inject({ method: "POST", url: "/owner/account/password", payload: { current_password: "x", new_password: "yyyyyyyy" } })).statusCode, 401);
  });

  it("switches the login, signs out the other sessions and keeps this browser signed in", async () => {
    const other = await login(F.ownerEmail, F.ownerPassword);
    const mine = await login(F.ownerEmail, F.ownerPassword);
    const next = "brand-new-password-42";
    const res = await changePw(mine.json().access_token, F.ownerPassword, next);
    assert.equal(res.statusCode, 200, res.body);
    assert.ok(res.json().access_token, "a fresh access token for this browser");
    assert.ok(rtOf(res), "a fresh refresh cookie for this browser");

    assert.equal((await login(F.ownerEmail, F.ownerPassword)).statusCode, 401, "old password no longer works");
    assert.equal((await login(F.ownerEmail, next)).statusCode, 200);
    const oldRefresh = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { rt: rtOf(other)! } });
    assert.equal(oldRefresh.statusCode, 401, "the other browser's session is revoked");
    const newRefresh = await app.inject({ method: "POST", url: "/auth/refresh", cookies: { rt: rtOf(res)! } });
    assert.equal(newRefresh.statusCode, 200, "this browser stays signed in");
    F.ownerPassword = next;
  });

  it("stops guessing after 5 tries", async () => {
    const token = (await login(F.ownerEmail, F.ownerPassword)).json().access_token as string;
    for (let i = 0; i < 5; i++) assert.equal((await changePw(token, `guess-${i}`, "whatever-new-1")).statusCode, 400);
    const blocked = await changePw(token, F.ownerPassword, "whatever-new-1");
    assert.equal(blocked.statusCode, 429, "even the right password is refused while limited");
  });
});

describe("staff PIN change", () => {
  it("refuses easy PINs and bad formats", async () => {
    const token = (await login(F.ownerEmail, F.ownerPassword)).json().access_token as string;
    for (const pin of ["1111", "1234", "9876"]) {
      const r = await app.inject({ method: "POST", url: "/owner/account/staff-pin", headers: bearer(token), payload: { pin } });
      assert.equal(r.json().error.code, "WEAK_PIN", pin);
    }
    for (const pin of ["12", "abcd", "123456789"]) {
      const r = await app.inject({ method: "POST", url: "/owner/account/staff-pin", headers: bearer(token), payload: { pin } });
      assert.equal(r.statusCode, 400, pin);
    }
  });

  it("sets the new PIN and ends every tablet session", async () => {
    const token = (await login(F.ownerEmail, F.ownerPassword)).json().access_token as string;
    const worker = await ownerDb.user.findFirstOrThrow({ where: { shop_id: F.shopId, role: "worker" } });
    const s = await ownerDb.authSession.create({
      data: { shop_id: F.shopId, user_id: worker.id, family_id: randomUUID(), token_hash: "0".repeat(64), expires_at: new Date(Date.now() + 3600_000) },
    });
    const r = await app.inject({ method: "POST", url: "/owner/account/staff-pin", headers: bearer(token), payload: { pin: "2580" } });
    assert.equal(r.statusCode, 200, r.body);
    const after = await ownerDb.user.findUniqueOrThrow({ where: { id: worker.id } });
    assert.ok(await verifySecret(after.pin_hash, "2580"));
    assert.ok(!(await verifySecret(after.pin_hash, "1357")));
    assert.ok((await ownerDb.authSession.findUniqueOrThrow({ where: { id: s.id } })).revoked_at, "tablet session revoked");
  });

  it("works on every plan, not just Full", async () => {
    await ownerDb.shop.update({ where: { id: F.shopId }, data: { tier: "menu_only" } });
    try {
      const token = (await login(F.ownerEmail, F.ownerPassword)).json().access_token as string;
      const r = await app.inject({ method: "POST", url: "/owner/account/staff-pin", headers: bearer(token), payload: { pin: "4826" } });
      assert.equal(r.statusCode, 200, r.body);
    } finally {
      await ownerDb.shop.update({ where: { id: F.shopId }, data: { tier: "full" } });
    }
  });
});

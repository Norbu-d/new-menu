import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse, RouteOptions } from "fastify";
import { requireAdmin } from "../src/admin/auth.js";
import { addressIn, saveOperator } from "../src/admin/cli.js";
import { adminPasswordProblem } from "../src/admin/password.js";
import { codeForStep, newTotpSecret, stepAt } from "../src/admin/totp.js";
import { resetLoginLimits } from "../src/auth/loginLimit.js";
import { prisma } from "../src/db/client.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { buildServer } from "../src/server.js";
import { addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
const routes: RouteOptions[] = [];
const tag = randomBytes(4).toString("hex");
const email = `op-${tag}@test.local`;
let op: { password: string; secret: string };
let adm: string;
let S: Fixture;
let table: { token: string };
let ownerToken: string;
let ownerRt: string;
let workerToken: string;
let dv: string;
const made: string[] = [];

const cookieOf = (r: LightMyRequestResponse, n: string) => (r.cookies as { name: string; value: string }[]).find((c) => c.name === n)?.value;
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
/** A code works once, so each sign-in in these tests first forgets the last used step. */
const freshCode = async () => {
  await ownerDb.operator.update({ where: { email }, data: { totp_last_step: 0n } });
  return codeForStep(op.secret, stepAt());
};
const login = (body: object) => app.inject({ method: "POST", url: "/admin/api/login", payload: body });
const signIn = async () => (adm = cookieOf(await login({ email, password: op.password, code: await freshCode() }), "adm")!);
const wrongCode = async () => { const c = codeForStep(op.secret, stepAt() + 5000); return [-1, 0, 1, 2].some((d) => codeForStep(op.secret, stepAt() + d) === c) ? "000000" : c; };
const call = (method: InjectOptions["method"], url: string, payload?: object, cookie = adm) =>
  app.inject({ method, url: `/admin/api/${url}`, cookies: { adm: cookie }, ...(payload ? { payload } : {}) });
const ownerLogin = (e: string, password: string) => app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: e, password } });
const pinLogin = (pin: string) => app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin } });
const lastAction = () => ownerDb.operatorAction.findFirstOrThrow({ where: { operator: { email } }, orderBy: { created_at: "desc" } });

before(async () => {
  app = await buildServer({ onRoute: (r) => void routes.push(r) });
  await app.ready();
  op = await saveOperator(ownerDb, email.toUpperCase(), false);
  adm = cookieOf(await login({ email, password: op.password, code: await freshCode() }), "adm")!;
  S = await createShop("2580");
  table = await addTable(S.shopId, "T1");
  const o = await ownerLogin(S.ownerEmail, S.ownerPassword);
  ownerToken = o.json().access_token;
  ownerRt = cookieOf(o, "rt")!;
  dv = cookieOf(await app.inject({ method: "POST", url: "/auth/devices", headers: bearer(ownerToken), payload: { label: "Counter" } }), "dv")!;
  workerToken = (await pinLogin(S.pin)).json().access_token;
});
beforeEach(() => { resetLoginLimits(); resetRateLimits(); });
after(async () => {
  await ownerDb.$executeRawUnsafe("ALTER TABLE operator_actions DISABLE TRIGGER operator_actions_no_change");
  await ownerDb.operatorAction.deleteMany({ where: { operator: { email } } });
  await ownerDb.$executeRawUnsafe("ALTER TABLE operator_actions ENABLE TRIGGER operator_actions_no_change");
  await ownerDb.operatorSession.deleteMany({ where: { operator: { email } } });
  await ownerDb.operatorDevice.deleteMany({ where: { operator: { email } } });
  await ownerDb.operator.delete({ where: { email } });
  for (const id of [S.shopId, ...made]) await dropShop(id);
  await app.close();
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("authenticator codes", () => {
  it("match the RFC 6238 test values, here and in the database, and allow one step of clock drift", async () => {
    const rfc = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    assert.equal(codeForStep(rfc, stepAt(59_000)), "287082");
    assert.equal(codeForStep(rfc, stepAt(1111111109_000)), "081804");
    assert.equal(codeForStep(rfc, stepAt(20000000000_000)), "353130");
    const inDb = async (secret: string, code: string, step: number) => (await ownerDb.$queryRaw<{ s: bigint | null }[]>`SELECT admin_code_step(${secret}, ${code}, ${step}::bigint) AS s`)[0]!.s;
    assert.equal(await inDb(rfc, "287082", stepAt(59_000)), BigInt(stepAt(59_000)));
    assert.equal(await inDb(rfc, "353130", stepAt(20000000000_000)), BigInt(stepAt(20000000000_000)));
    const now = stepAt(1_700_000_000_000);
    assert.equal(await inDb(rfc, codeForStep(rfc, now - 1), now), BigInt(now - 1));
    assert.equal(await inDb(rfc, codeForStep(rfc, now - 2), now), null);
    for (let i = 0; i < 40; i++) { // the two sides agree for any secret
      const secret = newTotpSecret();
      assert.equal(await inDb(secret, codeForStep(secret, now + i), now + i), BigInt(now + i));
    }
  });
});

describe("who gets in", () => {
  it("every /admin/api route except login, logout and the trusted laptop check has the admin guard, and refuses owner and staff logins", async () => {
    const api = routes.filter((r) => r.url.startsWith("/admin/api/") && r.method !== "HEAD");
    assert.ok(api.length >= 10);
    const open = api.filter((r) => ![r.preHandler ?? []].flat().includes(requireAdmin as never)).map((r) => r.url).sort();
    assert.deepEqual(open, ["/admin/api/laptop", "/admin/api/login", "/admin/api/logout"]);
    for (const r of api.filter((x) => !open.includes(x.url))) {
      const url = r.url.replace(/:\w+/g, S.shopId);
      const method = [r.method].flat()[0] as "GET";
      for (const extra of [{}, { headers: bearer(ownerToken) }, { headers: bearer(workerToken) }, { cookies: { adm: ownerRt, rt: ownerRt, dv } }]) {
        const res = await app.inject({ method, url, ...(method === "GET" ? {} : { payload: {} }), ...extra });
        assert.equal(res.statusCode, 401, `${method} ${url} ${JSON.stringify(Object.keys(extra))}`);
      }
    }
  });

  it("the admin cookie opens nothing on the owner or staff side", async () => {
    for (const url of ["/owner/shop", "/staff/snapshot", "/auth/me"]) {
      assert.equal((await app.inject({ method: "GET", url, cookies: { adm, rt: adm } })).statusCode, 401, url);
    }
  });

  it("needs password and code together, says the same for every failure, and a code works once", async () => {
    const code = await freshCode();
    const bad = [
      await login({ email, password: "wrong", code }),
      await login({ email, password: op.password, code: code === "000000" ? "000001" : "000000" }),
      await login({ email: "nobody@test.local", password: op.password, code }),
    ];
    for (const r of bad) assert.equal(r.statusCode, 401);
    assert.equal(new Set(bad.map((r) => r.body)).size, 1);
    const ok = await login({ email, password: op.password, code });
    assert.equal(ok.statusCode, 200, ok.body);
    const c = (ok.cookies as { name: string; httpOnly?: boolean; sameSite?: string; path?: string }[]).find((x) => x.name === "adm")!;
    assert.deepEqual([c.httpOnly, c.sameSite, c.path], [true, "Strict", "/admin"]);
    assert.equal((await login({ email, password: op.password, code })).statusCode, 401, "replayed code");
    await signIn();
  });

  it("pauses after 10 wrong tries, even with the right details", async () => {
    for (let i = 0; i < 10; i++) await login({ email, password: "wrong", code: "123456" });
    assert.equal((await login({ email, password: op.password, code: await freshCode() })).statusCode, 429);
  });

  it("a new sign-in ends the one before it, and says what happened since the last one", async () => {
    const before = adm;
    await login({ email, password: op.password, code: await wrongCode() });
    const r = await login({ email, password: op.password, code: await freshCode() });
    assert.equal((await call("GET", "me", undefined, before)).statusCode, 401);
    const { news } = r.json();
    assert.deepEqual([news.wrong_codes, news.ended_other], [1, 1]);
    assert.ok(news.previous_at);
    adm = cookieOf(r, "adm")!;
  });

  it("five wrong codes pause the login for 15 minutes, also after a restart; a wrong password uses none of them", async () => {
    for (let i = 0; i < 5; i++) await login({ email, password: "wrong", code: "123456" });
    assert.equal((await ownerDb.operator.findUniqueOrThrow({ where: { email } })).wrong_codes, 0);
    for (let i = 0; i < 5; i++) assert.equal((await login({ email, password: op.password, code: await wrongCode() })).statusCode, 401);
    resetLoginLimits(); // what a restart does to the counts kept in memory
    assert.equal((await login({ email, password: op.password, code: await freshCode() })).statusCode, 401, "right code, still paused");
    assert.equal((await call("GET", "me")).statusCode, 200, "someone else's guesses do not sign out the open session");
    await ownerDb.operator.update({ where: { email }, data: { locked_until: new Date(Date.now() - 1000) } });
    await signIn();
    assert.equal((await call("GET", "me")).statusCode, 200);
    assert.ok((await ownerDb.operatorAction.count({ where: { operator: { email }, action: "wrong_code" } })) >= 5);
  });

  it("every change needs a code from the last 10 minutes; looking and unlocking a tablet do not", async () => {
    const stale = () => ownerDb.operatorSession.updateMany({ where: { operator: { email }, revoked_at: null }, data: { confirmed_at: new Date(Date.now() - 11 * 60_000) } });
    await stale();
    const owner = await ownerDb.user.findFirstOrThrow({ where: { shop_id: S.shopId, role: "owner" } });
    const changes: ["POST" | "PUT", string, object][] = [
      ["POST", `shops/${S.shopId}/owners/${owner.id}/reset-password`, {}], ["POST", `shops/${S.shopId}/reset-pin`, {}], ["PUT", `shops/${S.shopId}/paused`, { paused: true }],
      ["PUT", `shops/${S.shopId}/tier`, { tier: "sink" }], ["PUT", `shops/${S.shopId}/features/pickup`, { on: true }], ["PUT", `shops/${S.shopId}/features/table_ring`, { on: true }],
      ["POST", "shops", { name: `Stale ${tag}`, owner_email: `stale-${tag}@test.local`, tables: 1 }],
    ];
    const writes = routes.filter((r) => r.url.startsWith("/admin/api/shops") && !["GET", "HEAD"].includes(String(r.method)));
    // The two features share a route, and unlock-tablets is the one that needs no code.
    assert.equal(writes.length, changes.length, "add a new write route to this list");
    for (const [m, url, body] of changes) assert.equal((await call(m, url, body)).json().error?.code, "CONFIRM_CODE", url);
    assert.equal((await ownerDb.shop.findUniqueOrThrow({ where: { id: S.shopId } })).status, "active");
    assert.equal(await ownerDb.shop.count({ where: { name: `Stale ${tag}` } }), 0);
    for (const url of ["shops", "actions", "me"]) assert.equal((await call("GET", url)).statusCode, 200);
    assert.equal((await call("POST", `shops/${S.shopId}/unlock-tablets`)).statusCode, 200);

    assert.equal((await call("POST", "confirm", { code: await wrongCode() })).json().error.code, "WRONG_CODE");
    assert.equal((await call("PUT", `shops/${S.shopId}/tier`, { tier: "sink" })).statusCode, 403);
    assert.equal((await call("POST", "confirm", { code: await freshCode() })).statusCode, 200);
    assert.equal((await call("PUT", `shops/${S.shopId}/tier`, { tier: "sink" })).statusCode, 200);
    assert.equal((await call("PUT", `shops/${S.shopId}/tier`, { tier: "full" })).statusCode, 200);

    for (let i = 0; i < 5; i++) assert.equal((await call("POST", "confirm", { code: await wrongCode() })).statusCode, 400);
    assert.equal((await call("GET", "me")).statusCode, 401, "guessing the code here signs this session out");
    await ownerDb.operator.update({ where: { email }, data: { locked_until: null } });
    await signIn();
  });

  it("refuses a write sent from another site", async () => {
    const r = await app.inject({ method: "PUT", url: `/admin/api/shops/${S.shopId}/paused`, cookies: { adm }, headers: { origin: "https://evil.example" }, payload: { paused: true } });
    assert.equal(r.statusCode, 403);
    assert.equal((await ownerDb.shop.findUniqueOrThrow({ where: { id: S.shopId } })).status, "active");
  });

  it("ends on sign-out, after idle time, at its expiry and on --reset", async () => {
    const fresh = async () => cookieOf(await login({ email, password: op.password, code: await freshCode() }), "adm")!;
    const row = (cookie: string) => decodeURIComponent(cookie).split(".")[0]!;
    const out = await fresh();
    assert.equal((await call("GET", "me", undefined, out)).statusCode, 200);
    await call("POST", "logout", {}, out);
    assert.equal((await call("GET", "me", undefined, out)).statusCode, 401);
    const idle = await fresh();
    await ownerDb.operatorSession.update({ where: { id: row(idle) }, data: { last_seen_at: new Date(Date.now() - 31 * 60_000) } });
    assert.equal((await call("GET", "shops", undefined, idle)).statusCode, 401);
    const old = await fresh();
    await ownerDb.operatorSession.update({ where: { id: row(old) }, data: { expires_at: new Date(Date.now() - 1000) } });
    assert.equal((await call("GET", "shops", undefined, old)).statusCode, 401);
    await assert.rejects(saveOperator(ownerDb, email, false), /already has an admin login/);
    await signIn();
    await ownerDb.operator.update({ where: { email }, data: { locked_until: new Date(Date.now() + 600_000) } });
    op = await saveOperator(ownerDb, email, true);
    assert.equal((await call("GET", "me")).statusCode, 401, "reset signs everyone out");
    assert.equal((await lastAction()).action, "login_reset");
    adm = await fresh(); // the reset also ends a pause
    assert.equal((await call("GET", "me")).statusCode, 200);
  });

  it("the app's database role cannot touch the tables, or call a function without a live session", async () => {
    for (const t of ["operators", "operator_sessions", "operator_actions", "operator_devices"]) {
      await assert.rejects(prisma.$queryRawUnsafe(`SELECT * FROM ${t}`), /permission denied/, t);
    }
    const operator = await ownerDb.operator.findUniqueOrThrow({ where: { email } });
    for (const f of [`admin_require('${randomUUID()}'::uuid, 'x')`, `admin_require_fresh('${randomUUID()}'::uuid, 'x')`, `admin_use_code('${operator.id}'::uuid, '1')`, "admin_code_step('A', '1', 1::bigint)", `admin_device_owner('${randomUUID()}'::uuid, 'x')`]) {
      await assert.rejects(prisma.$queryRawUnsafe(`SELECT ${f}`), /permission denied/, f);
    }
    // Someone who can run SQL as the app still needs the phone: no secret to read, and no session without a code.
    const [seen] = await prisma.$queryRawUnsafe<object[]>(`SELECT * FROM admin_login_candidate('${email}')`);
    assert.deepEqual(Object.keys(seen!).sort(), ["id", "password_hash"]);
    const [opened] = await prisma.$queryRawUnsafe<{ ok: boolean }[]>(`SELECT admin_open_session('${operator.id}'::uuid, '${await wrongCode()}', '${randomUUID()}'::uuid, 'x', 60) AS ok`);
    assert.equal(opened!.ok, false);
    const dev = await ownerDb.operatorDevice.create({ data: { id: randomUUID(), operator_id: operator.id, token_hash: "the real hash", expires_at: new Date(Date.now() + 60_000) } });
    for (const h of ["x", ""]) {
      const [t] = await prisma.$queryRawUnsafe<{ ok: boolean }[]>(`SELECT admin_open_trusted_session('${operator.id}'::uuid, '${dev.id}'::uuid, '${h}', '${randomUUID()}'::uuid, 'x', 60) AS ok`);
      assert.equal(t!.ok, false, "a laptop's id alone opens nothing");
    }
    await ownerDb.operatorDevice.delete({ where: { id: dev.id } });
    const fns = await ownerDb.$queryRaw<{ name: string; args: string; definer: boolean; pub: boolean }[]>`
      SELECT p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args, p.prosecdef AS definer,
             EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS pub
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname LIKE 'admin\_%'`;
    assert.ok(fns.length >= 12);
    assert.ok(fns.every((f) => f.definer && !f.pub));
    const fake: Record<string, string> = { uuid: `'${S.shopId}'`, text: "'full'", boolean: "true", integer: "5" };
    for (const f of fns.filter((x) => !["admin_require", "admin_require_fresh", "admin_use_code", "admin_code_step", "admin_login_candidate", "admin_open_session", "admin_sign_out", "admin_device_owner", "admin_device_known", "admin_open_trusted_session"].includes(x.name))) {
      const args = f.args.split(", ").map((a) => { const t = a.split(" ").slice(1).join(" "); return `${fake[t]}::${t}`; });
      await assert.rejects(prisma.$queryRawUnsafe(`SELECT 1 FROM (SELECT ${f.name}(${args.join(", ")})) x`), /ADMIN_SIGNED_OUT/, f.name);
    }
  });

  describe("own password and trusted laptop", () => {
    const mine = "yak ladder plum monsoon";
    const later = (o: object) => ownerDb.operatorSession.updateMany({ where: { operator: { email }, revoked_at: null }, data: o });
    const at = (admt: string, method: InjectOptions["method"], url: string, payload?: object, cookie = adm) => app.inject({ method, url: `/admin/api/${url}`, cookies: { adm: cookie, admt }, ...(payload ? { payload } : {}) });
    const trusted = async (admt: string) => (await at(admt, "GET", "laptop")).json().trusted;
    const trust = async () => { const r = await login({ email, password: op.password, code: await freshCode(), trust: true }); assert.equal(r.statusCode, 200, r.body); adm = cookieOf(r, "adm")!; return cookieOf(r, "admt")!; };

    it("refuses easy passwords", () => {
      for (const p of ["short words", "123456789012345", "aaaaaaaaaaaaaaa", "my password is long", `xx ${email.split("@")[0]} yy zz`]) assert.ok(adminPasswordProblem(p, email), p);
      assert.equal(adminPasswordProblem(mine, email), null);
    });

    it("the operator chooses a password, on the command line or on the page", async () => {
      await assert.rejects(saveOperator(ownerDb, email, true, "tooshort"), /at least 12/);
      await signIn();
      assert.equal((await call("POST", "password", { current: "wrong", next: mine })).json().error.code, "WRONG_PASSWORD");
      assert.equal((await call("POST", "password", { current: op.password, next: "tooshort" })).statusCode, 400);
      await later({ confirmed_at: new Date(Date.now() - 11 * 60_000) });
      assert.equal((await call("POST", "password", { current: op.password, next: mine })).json().error.code, "CONFIRM_CODE");
      assert.equal((await call("POST", "confirm", { code: await freshCode() })).statusCode, 200);
      const r = await call("POST", "password", { current: op.password, next: mine });
      assert.equal(r.statusCode, 200, r.body);
      assert.equal((await call("GET", "me")).statusCode, 200, "the open page stays signed in");
      assert.equal((await login({ email, password: op.password, code: await freshCode() })).statusCode, 401, "old password");
      op.password = mine;
      await signIn();
    });

    it("asks for the code on every browser, except one that was marked after a code", async () => {
      assert.equal((await login({ email, password: op.password })).statusCode, 401);
      assert.equal((await login({ email, password: op.password, code: "" })).statusCode, 401);
      const plain = await login({ email, password: op.password, code: await freshCode() });
      assert.equal(cookieOf(plain, "admt"), undefined, "not marked unless asked");
      const admt = await trust();
      const c = await app.inject({ method: "POST", url: "/admin/api/login", cookies: { admt }, payload: { email, password: op.password, trust: true } });
      assert.equal(c.statusCode, 200, c.body);
      assert.equal(cookieOf(c, "admt"), undefined, "a sign-in without a code does not start 10 new days");
      assert.equal((await lastAction()).action, "sign_in");
      assert.deepEqual((await lastAction()).detail, { ended_other: 1, trusted_laptop: true });
      assert.equal((await app.inject({ method: "POST", url: "/admin/api/login", cookies: { admt }, payload: { email, password: "wrong" } })).statusCode, 401);
      assert.equal((await login({ email, password: op.password })).statusCode, 401, "another browser");
      assert.equal(await trusted("forged"), false);
      adm = cookieOf(c, "adm")!;
      assert.equal((await at(admt, "GET", "me")).json().trusted, true);
      assert.equal((await call("GET", "me")).json().trusted, false);
      // A session that opened without a code cannot make a laptop trusted, not even with SQL as the app.
      const open = await ownerDb.operatorSession.findFirstOrThrow({ where: { operator: { email }, revoked_at: null } });
      const [t] = await prisma.$queryRaw<{ ok: boolean }[]>`SELECT admin_trust_device(${open.id}::uuid, ${open.token_hash}, ${randomUUID()}::uuid, 'x') AS ok`;
      assert.equal(t!.ok, false);
    });

    it("a change asks for the password on a trusted laptop, and for a code anywhere else", async () => {
      const admt = await trust();
      const change = () => at(admt, "PUT", `shops/${S.shopId}/tier`, { tier: "full" });
      await later({ confirmed_at: new Date(Date.now() - 11 * 60_000) });
      assert.equal((await change()).json().error.code, "CONFIRM_CODE");
      assert.equal((await at(admt, "POST", "confirm", { password: "wrong" })).json().error.code, "WRONG_PASSWORD");
      assert.equal((await call("POST", "confirm", { password: op.password })).json().error.code, "NEED_CODE", "stolen session without the laptop");
      assert.equal((await call("POST", "confirm", {})).statusCode, 400);
      assert.equal((await change()).statusCode, 403);
      assert.equal((await at(admt, "POST", "confirm", { password: op.password })).statusCode, 200);
      assert.equal((await change()).statusCode, 200);
      for (let i = 0; i < 9; i++) await at(admt, "POST", "confirm", { password: "wrong" });
      assert.equal((await at(admt, "POST", "confirm", { password: op.password })).statusCode, 429, "wrong passwords here count like wrong sign-ins");
    });

    it("trust ends after 10 days, on request, on a new password and on --reset", async () => {
      const refused = async (admt: string, why: string) => {
        assert.equal(await trusted(admt), false, why);
        assert.equal((await app.inject({ method: "POST", url: "/admin/api/login", cookies: { admt }, payload: { email, password: op.password } })).statusCode, 401, why);
      };
      const old = await trust();
      const row = await ownerDb.operatorDevice.findFirstOrThrow({ where: { operator: { email }, revoked_at: null }, orderBy: { created_at: "desc" } });
      const days = (row.expires_at.getTime() - Date.now()) / 86_400_000;
      assert.ok(days > 9.9 && days <= 10.01);
      await ownerDb.operatorDevice.update({ where: { id: row.id }, data: { expires_at: new Date(Date.now() - 1000) } });
      await refused(old, "10 days over");
      const lost = await trust();
      assert.ok((await call("POST", "forget-laptops")).json().forgotten >= 1);
      await refused(lost, "asked everywhere");
      const before = await trust();
      const next = `${mine} river`;
      assert.equal((await call("POST", "password", { current: op.password, next })).statusCode, 200);
      op.password = next;
      await refused(before, "new password");
      const reset = await trust();
      op = await saveOperator(ownerDb, email, true);
      await refused(reset, "--reset");
      await signIn();
    });

    it("wrong codes elsewhere do not lock the operator out of their own laptop", async () => {
      const admt = await trust();
      for (let i = 0; i < 5; i++) await login({ email, password: op.password, code: await wrongCode() });
      resetLoginLimits();
      const r = await app.inject({ method: "POST", url: "/admin/api/login", cookies: { admt }, payload: { email, password: op.password } });
      assert.equal(r.statusCode, 200, r.body);
      await ownerDb.operator.update({ where: { email }, data: { locked_until: null } });
      await signIn();
    });
  });

  it("the action log cannot be edited, even by the database owner", async () => {
    await assert.rejects(ownerDb.operatorAction.updateMany({ data: { action: "x" } }), /append-only/);
    await assert.rejects(ownerDb.operatorAction.deleteMany(), /append-only/);
  });
});

describe("what it can do", () => {
  it("lists every restaurant with its owner, plan and status", async () => {
    const r = await call("GET", "shops");
    const s = r.json().shops.find((x: { id: string }) => x.id === S.shopId);
    assert.equal(s.owners[0].email, S.ownerEmail);
    assert.deepEqual([s.slug, s.tier, s.status], [S.slug, "full", "active"]);
    assert.ok(!/hash|argon2/.test(r.body));
  });

  it("resets an owner password: the old one and old sessions stop, the new one works", async () => {
    const owner = await ownerDb.user.findFirstOrThrow({ where: { shop_id: S.shopId, role: "owner" } });
    const worker = await ownerDb.user.findFirstOrThrow({ where: { shop_id: S.shopId, role: "worker" } });
    assert.equal((await call("POST", `shops/${S.shopId}/owners/${worker.id}/reset-password`)).statusCode, 404);
    const r = await call("POST", `shops/${S.shopId}/owners/${owner.id}/reset-password`);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await ownerLogin(S.ownerEmail, S.ownerPassword)).statusCode, 401);
    assert.equal((await app.inject({ method: "POST", url: "/auth/refresh", cookies: { rt: ownerRt } })).statusCode, 401);
    S.ownerPassword = r.json().password;
    const o = await ownerLogin(S.ownerEmail, S.ownerPassword);
    assert.equal(o.statusCode, 200);
    ownerToken = o.json().access_token;
    ownerRt = cookieOf(o, "rt")!;
    assert.equal((await lastAction()).action, "reset_owner_password");
  });

  it("lets an owner back in who is paused after too many wrong passwords", async () => {
    for (let i = 0; i < 10; i++) assert.equal((await ownerLogin(S.ownerEmail, "forgotten")).statusCode, 401);
    assert.equal((await ownerLogin(S.ownerEmail, S.ownerPassword)).statusCode, 429, "locked out");
    const shop = (await call("GET", "shops")).json().shops.find((s: { id: string }) => s.id === S.shopId);
    const r = await call("POST", `shops/${S.shopId}/owners/${shop.owners[0].id}/reset-password`);
    S.ownerPassword = r.json().password;
    const o = await ownerLogin(S.ownerEmail, S.ownerPassword);
    assert.equal(o.statusCode, 200);
    ownerToken = o.json().access_token;
    ownerRt = cookieOf(o, "rt")!;
  });

  it("the --live command takes the address from what Neon's Copy button gives", () => {
    const u = "postgresql://o:p%40w@ep-x.example.test/neondb?sslmode=require";
    for (const s of [u, `psql '${u}'`, `  "${u}"  `]) assert.equal(addressIn(s), u);
    assert.throws(() => addressIn("hello"), /not a database address/);
  });

  it("resets a staff PIN and clears the lockout; unlock alone keeps the PIN", async () => {
    for (let i = 0; i < 5; i++) await pinLogin("0001");
    assert.equal((await pinLogin(S.pin)).statusCode, 423);
    assert.equal((await call("GET", "shops")).json().shops.find((x: { id: string }) => x.id === S.shopId).locked_tablets, 1);
    assert.deepEqual((await call("POST", `shops/${S.shopId}/unlock-tablets`)).json(), { unlocked: 1 });
    assert.equal((await pinLogin(S.pin)).statusCode, 200);
    for (let i = 0; i < 5; i++) await pinLogin("0001");
    const r = await call("POST", `shops/${S.shopId}/reset-pin`);
    const pin = r.json().pin as string;
    assert.match(pin, /^\d{4}$/);
    if (pin !== S.pin) assert.equal((await pinLogin(S.pin)).statusCode, 401);
    const ok = await pinLogin(pin);
    assert.equal(ok.statusCode, 200);
    workerToken = ok.json().access_token;
    S.pin = pin;
  });

  it("pauses at once for the owner and guests, while staff finish and print the open bill, then resumes", async () => {
    const page = await app.inject({ method: "GET", url: `/m/${S.slug}/t/${table.token}` });
    const cid = cookieOf(page, "cid")!;
    const order = () => app.inject({ method: "POST", url: `/m/${S.slug}/t/${table.token}/orders`, cookies: { cid }, payload: { client_ref: randomUUID(), items: [{ item_id: S.itemId, qty: 1 }] } });
    assert.equal((await order()).statusCode, 201);
    assert.equal((await call("PUT", `shops/${S.shopId}/tier`, { tier: "menu_only" })).json().error.code, "OPEN_BILLS");
    await ownerDb.shop.update({ where: { id: S.shopId }, data: { status: "trial" } });
    assert.equal((await call("PUT", `shops/${S.shopId}/paused`, { paused: true })).json().status, "suspended");

    const owner = (url: string) => app.inject({ method: "GET", url, headers: bearer(ownerToken) });
    for (const url of ["/owner/shop", "/owner/dashboard", "/staff/snapshot", "/auth/devices"]) assert.equal((await owner(url)).json().error?.code, "SHOP_SUSPENDED", url);
    assert.equal((await app.inject({ method: "POST", url: "/auth/refresh", cookies: { rt: ownerRt } })).statusCode, 401);
    assert.equal((await ownerLogin(S.ownerEmail, S.ownerPassword)).statusCode, 401);
    assert.equal((await order()).statusCode, 403);

    const staff = (method: "GET" | "POST", url: string, payload?: object) => app.inject({ method, url, headers: bearer(workerToken), ...(payload ? { payload } : {}) });
    const again = await pinLogin(S.pin);
    assert.equal(again.statusCode, 200, "a locked tablet can be opened to finish the bill");
    const snap = (await staff("GET", "/staff/snapshot")).json();
    assert.equal(snap.paused, true);
    const id = snap.orders[0].id;
    for (const [from, to] of [["pending", "preparing"], ["preparing", "served"]]) {
      assert.equal((await staff("POST", `/staff/orders/${id}/transition`, { action_id: randomUUID(), from, to })).statusCode, 200);
    }
    const sid = snap.sessions[0].id;
    assert.equal((await staff("POST", `/staff/sessions/${sid}/close`, { payment_method: "cash" })).statusCode, 200);
    assert.equal((await staff("GET", `/staff/sessions/${sid}/bill.pdf`)).statusCode, 200);
    assert.equal((await staff("POST", `/staff/menu/${S.itemId}/availability`, { available: false })).json().error.code, "SHOP_SUSPENDED");

    assert.equal((await call("PUT", `shops/${S.shopId}/paused`, { paused: false })).json().status, "trial", "back to what it was");
    assert.equal((await owner("/owner/shop")).statusCode, 200);
  });

  it("changes the plan and logs what it was", async () => {
    assert.equal((await call("PUT", `shops/${S.shopId}/tier`, { tier: "platinum" })).statusCode, 400);
    assert.equal((await call("PUT", `shops/${S.shopId}/tier`, { tier: "menu_only" })).statusCode, 200);
    assert.deepEqual((await lastAction()).detail, { from: "full", to: "menu_only" });
    assert.equal((await call("PUT", `shops/${S.shopId}/tier`, { tier: "full" })).statusCode, 200);
    assert.equal((await call("PUT", `shops/${randomUUID()}/tier`, { tier: "full" })).statusCode, 404);
  });

  it("switches pickup and the table ring for a restaurant, only on the full plan, and logs each change once", async () => {
    const put = (feature: string, on: boolean, id = S.shopId) => call("PUT", `shops/${id}/features/${feature}`, { on });
    const listed = async () => (await call("GET", "shops")).json().shops.find((x: { id: string }) => x.id === S.shopId).features;
    assert.deepEqual(await listed(), { pickup: false, table_ring: false, open_pickup: 0, phone_orders: false, waiting_phone: 0 });
    assert.equal((await put("pickup", true)).statusCode, 200);
    const one = await ownerDb.pickupSettings.findUniqueOrThrow({ where: { shop_id: S.shopId } });
    assert.match(one.token, /^[A-Za-z0-9_-]{16}$/);
    assert.notEqual(one.token, one.screen_token);
    assert.equal((await app.inject({ method: "GET", url: `/p/${S.slug}/${one.token}` })).statusCode, 200);
    assert.deepEqual(await listed(), { pickup: true, table_ring: false, open_pickup: 0, phone_orders: false, waiting_phone: 0 });
    assert.equal((await put("table_ring", true)).statusCode, 200);
    const n = () => ownerDb.operatorAction.count({ where: { target_shop_id: S.shopId, action: { startsWith: "feature_" } } });
    assert.equal(await n(), 2);
    await put("table_ring", true);
    assert.equal(await n(), 2, "a repeated tap changes and logs nothing");
    await put("pickup", false);
    await put("pickup", true);
    assert.equal((await ownerDb.pickupSettings.findUniqueOrThrow({ where: { shop_id: S.shopId } })).token, one.token, "the printed code works again");
    assert.equal((await put("phone_orders", true)).statusCode, 200);
    assert.deepEqual((await lastAction()).detail, { feature: "phone_orders", open_orders: 0 });
    assert.deepEqual(await listed(), { pickup: true, table_ring: true, open_pickup: (await listed()).open_pickup, phone_orders: true, waiting_phone: 0 });
    assert.equal((await put("phone_orders", false)).json().on, false);
    for (const f of ["pickup", "table_ring"]) assert.equal((await put(f, false)).statusCode, 200);
    assert.deepEqual((await lastAction()).detail, { feature: "table_ring", open_orders: 0 });
    assert.equal((await put("everything", true)).statusCode, 400);
    assert.equal((await put("pickup", true, randomUUID())).statusCode, 404);
    await call("PUT", `shops/${S.shopId}/tier`, { tier: "menu_only" });
    assert.equal((await put("pickup", true)).json().error.code, "NOT_FULL");
    await call("PUT", `shops/${S.shopId}/tier`, { tier: "full" });
  });

  it("adds a restaurant that works, and adds nothing when a check fails", async () => {
    const body = { name: `Admin Made ${tag}`, owner_email: `New-${tag}@Test.local`, tables: 2, menu_csv: "section,dish,price,veg\nMains,Ema Datshi,180,yes\n" };
    const count = () => ownerDb.shop.count();
    const n = await count();
    for (const [change, re] of [
      [{ owner_email: S.ownerEmail }, /already owns/], [{ slug: S.slug }, /already uses that link/], [{ name: "x" }, /2-80/], [{ gst_registered: true }, /TIN/],
      [{ menu_csv: "section,dish,price,veg\nMains,Ema,free,yes\n" }, /Row 2/],
    ] as const) {
      const r = await call("POST", "shops", { ...body, ...change });
      assert.ok(r.statusCode >= 400 && r.statusCode < 500, r.body);
      assert.match(r.json().error.message, re);
    }
    assert.equal(await count(), n);

    const r = await call("POST", "shops", body);
    assert.equal(r.statusCode, 201, r.body);
    const b = r.json();
    made.push(b.id);
    assert.deepEqual([b.owner_email, b.dishes, b.tables], [`new-${tag}@test.local`, 1, 2]);
    assert.equal((await ownerLogin(b.owner_email, b.password)).statusCode, 200);
    const t = await ownerDb.table.findFirstOrThrow({ where: { shop_id: b.id } });
    assert.match((await app.inject({ method: "GET", url: `/m/${b.slug}/t/${t.token}` })).body, /Ema Datshi/);
    assert.equal(await ownerDb.invoiceCounter.count({ where: { shop_id: b.id } }), 1);
    const twin = await Promise.all([1, 2].map((i) => call("POST", "shops", { name: `Twin ${tag} ${i}`, owner_email: `twin-${tag}@test.local`, tables: 0 })));
    assert.deepEqual(twin.map((x) => x.statusCode).sort(), [201, 409], "one email, two taps at once");
    made.push(twin.find((x) => x.statusCode === 201)!.json().id);
  });

  it("logged every action, with no password, PIN or hash in the log", async () => {
    const rows = await ownerDb.operatorAction.findMany({ where: { operator: { email } } });
    const kinds = new Set(rows.map((r) => r.action));
    for (const k of ["sign_in", "reset_owner_password", "reset_staff_pin", "unlock_tablets", "pause", "resume", "change_plan", "add_restaurant", "wrong_code", "login_reset", "feature_on", "feature_off", "trust_laptop", "forget_laptops", "change_password"]) assert.ok(kinds.has(k), k);
    const text = JSON.stringify(rows.map((r) => r.detail));
    assert.ok(!text.includes(S.ownerPassword) && !text.includes(`"${S.pin}"`) && !/argon2|password|"pin"/.test(text));
    assert.equal((await call("GET", "actions")).json().actions.length, Math.min(100, rows.length));
  });
});

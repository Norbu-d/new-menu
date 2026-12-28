import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse, RouteOptions } from "fastify";
import { requireAdmin } from "../src/admin/auth.js";
import { addressIn, saveOperator } from "../src/admin/cli.js";
import { codeForStep, matchCode, stepAt } from "../src/admin/totp.js";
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
  await ownerDb.operator.delete({ where: { email } });
  for (const id of [S.shopId, ...made]) await dropShop(id);
  await app.close();
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("authenticator codes", () => {
  it("match the RFC 6238 test values and allow one step of clock drift", () => {
    const rfc = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    assert.equal(codeForStep(rfc, stepAt(59_000)), "287082");
    assert.equal(codeForStep(rfc, stepAt(1111111109_000)), "081804");
    assert.equal(codeForStep(rfc, stepAt(20000000000_000)), "353130");
    const now = 1_700_000_000_000;
    assert.equal(matchCode(rfc, codeForStep(rfc, stepAt(now) - 1), now), stepAt(now) - 1);
    assert.equal(matchCode(rfc, codeForStep(rfc, stepAt(now) - 2), now), null);
  });
});

describe("who gets in", () => {
  it("every /admin/api route except login and logout has the admin guard, and refuses owner and staff logins", async () => {
    const api = routes.filter((r) => r.url.startsWith("/admin/api/") && r.method !== "HEAD");
    assert.ok(api.length >= 10);
    const open = api.filter((r) => ![r.preHandler ?? []].flat().includes(requireAdmin as never)).map((r) => r.url).sort();
    assert.deepEqual(open, ["/admin/api/login", "/admin/api/logout"]);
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
  });

  it("pauses after 10 wrong tries, even with the right details", async () => {
    for (let i = 0; i < 10; i++) await login({ email, password: "wrong", code: "123456" });
    assert.equal((await login({ email, password: op.password, code: await freshCode() })).statusCode, 429);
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
    op = await saveOperator(ownerDb, email, true);
    assert.equal((await call("GET", "me")).statusCode, 401, "reset signs everyone out");
    adm = await fresh();
  });

  it("the app's database role cannot touch the tables, or call a function without a live session", async () => {
    for (const t of ["operators", "operator_sessions", "operator_actions"]) {
      await assert.rejects(prisma.$queryRawUnsafe(`SELECT * FROM ${t}`), /permission denied/, t);
    }
    await assert.rejects(prisma.$queryRaw`SELECT admin_require(${randomUUID()}::uuid, 'x')`, /permission denied/);
    const fns = await ownerDb.$queryRaw<{ name: string; args: string; definer: boolean; pub: boolean }[]>`
      SELECT p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args, p.prosecdef AS definer,
             EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS pub
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname LIKE 'admin\_%'`;
    assert.ok(fns.length >= 12);
    assert.ok(fns.every((f) => f.definer && !f.pub));
    const fake: Record<string, string> = { uuid: `'${S.shopId}'`, text: "'full'", boolean: "true", integer: "5" };
    for (const f of fns.filter((x) => !["admin_require", "admin_login_candidate", "admin_open_session", "admin_sign_out"].includes(x.name))) {
      const args = f.args.split(", ").map((a) => { const t = a.split(" ").slice(1).join(" "); return `${fake[t]}::${t}`; });
      await assert.rejects(prisma.$queryRawUnsafe(`SELECT 1 FROM (SELECT ${f.name}(${args.join(", ")})) x`), /ADMIN_SIGNED_OUT/, f.name);
    }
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
    for (const k of ["sign_in", "reset_owner_password", "reset_staff_pin", "unlock_tablets", "pause", "resume", "change_plan", "add_restaurant"]) assert.ok(kinds.has(k), k);
    const text = JSON.stringify(rows.map((r) => r.detail));
    assert.ok(!text.includes(S.ownerPassword) && !text.includes(`"${S.pin}"`) && !/argon2|password|"pin"/.test(text));
    assert.equal((await call("GET", "actions")).json().actions.length, Math.min(100, rows.length));
  });
});

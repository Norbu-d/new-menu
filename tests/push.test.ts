import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, randomUUID, verify } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { prisma } from "../src/db/client.js";
import { withTenant } from "../src/db/tenant.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { encrypt, isPushService } from "../src/pickup/push.js";
import { resetPickupLimits } from "../src/pickup/guest.js";
import { buildServer } from "../src/server.js";
import { addItem, addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
let S: Fixture; // has pickup
let N: Fixture; // an ordinary table restaurant
let owner: string, worker: string, nOwner: string;
let table: { token: string }, nTable: { token: string };
let coke: string;

const cookieOf = (r: LightMyRequestResponse, n: string) => (r.cookies as { name: string; value: string }[]).find((c) => c.name === n)!.value;
const call = (method: "GET" | "POST" | "PATCH" | "PUT", url: string, token: string, payload?: object) => app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
const P = () => `/p/${S.slug}/pickup-token-000001`;
const SCREEN = () => `/p/${S.slug}/screen/screen-token-000001`;
const phone = async () => cookieOf(await app.inject({ method: "GET", url: P() }), "cid");
const order = async (name: string, o: { cid?: string; ref?: string; items?: { item_id: string; qty: number }[] } = {}) =>
  app.inject({ method: "POST", url: `${P()}/orders`, cookies: { cid: o.cid ?? (await phone()) }, payload: { client_ref: o.ref ?? randomUUID(), name, items: o.items ?? [{ item_id: S.itemId, qty: 1 }] } });
const row = (r: LightMyRequestResponse) => ownerDb.order.findUniqueOrThrow({ where: { public_id: r.json().public_id }, include: { session: true, pickup: true, call: true, items: true, table: true } });
const placed = async (name: string) => { const r = await order(name); assert.equal(r.statusCode, 201, r.body); return row(r); };
const step = (id: string, s: string, body: object = {}) => call("POST", `/staff/pickup/${id}/${s}`, worker, body);
const ready = (id: string) => call("POST", `/staff/orders/${id}/ready`, worker);
const pay = (id: string, total = "180.00", method = "cash") => step(id, "pay", { payment_method: method, expected_total: total });
const page = async (publicId: string) => (await app.inject({ method: "GET", url: `/p/o/${publicId}` })).body;
const screen = async () => (await app.inject({ method: "GET", url: SCREEN() })).body;
const settings = (b: object) => call("PATCH", "/owner/pickup", owner, b);
/** The super admin's switches. How that page sets them, and who may, is in admin.test.ts. */
const operator = (data: { enabled?: boolean; ring_tables?: boolean }) => ownerDb.pickupSettings.update({ where: { shop_id: S.shopId }, data });
const tableOrder = async (slug: string, token: string, item_id: string) => {
  const cid = cookieOf(await app.inject({ method: "GET", url: `/m/${slug}/t/${token}` }), "cid");
  return app.inject({ method: "POST", url: `/m/${slug}/t/${token}/orders`, cookies: { cid }, payload: { client_ref: randomUUID(), items: [{ item_id, qty: 1 }] } });
};
const board = async () => (await call("GET", "/staff/snapshot", worker)).json();
const move = (id: string, from: string, to: string) => call("POST", `/staff/orders/${id}/transition`, worker, { action_id: randomUUID(), from, to, ...(to === "cancelled" ? { reason: "test cancel" } : {}) });

before(async () => {
  app = await buildServer();
  await app.ready();
  S = await createShop("2580");
  N = await createShop("9753");
  table = await addTable(S.shopId, "T1");
  nTable = await addTable(N.shopId, "T1");
  coke = await addItem(S.shopId, "Coke", "60.00", { category: "Drinks" });
  await ownerDb.pickupSettings.create({ data: { shop_id: S.shopId, enabled: true, token: "pickup-token-000001", screen_token: "screen-token-000001" } });
  for (const f of [S, N]) {
    await ownerDb.shop.update({ where: { id: f.shopId }, data: { gst_registered: true, tin: "TEST000001" } });
    await ownerDb.invoiceCounter.create({ data: { shop_id: f.shopId } });
  }
  const login = async (f: Fixture) => (await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: f.ownerEmail, password: f.ownerPassword } })).json().access_token as string;
  owner = await login(S);
  nOwner = await login(N);
  const dv = cookieOf(await call("POST", "/auth/devices", owner, { label: "Counter" }), "dv");
  worker = (await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: S.pin } })).json().access_token;
});
beforeEach(() => { resetRateLimits(); resetPickupLimits(); });
after(async () => {
  await dropShop(S.shopId);
  await dropShop(N.shopId);
  await app.close();
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

/** The phone's side of RFC 8291, written apart from push.ts and proven on the RFC's own example below. */
function decrypt(body: Buffer, privateKey: Buffer, auth: Buffer): string {
  const me = createECDH("prime256v1"); me.setPrivateKey(privateKey);
  const salt = body.subarray(0, 16), sender = body.subarray(21, 21 + body[20]!), data = body.subarray(21 + body[20]!);
  const ikm = Buffer.from(hkdfSync("sha256", me.computeSecret(sender), auth, Buffer.concat([Buffer.from("WebPush: info\0"), me.getPublicKey(), sender]), 32));
  const k = (n: string, l: number) => Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from(`Content-Encoding: ${n}\0`), l));
  const d = createDecipheriv("aes-128-gcm", k("aes128gcm", 16), k("nonce", 12));
  d.setAuthTag(data.subarray(-16));
  const out = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
  assert.equal(out.at(-1), 2);
  return out.subarray(0, -1).toString();
}
const un = (s: string) => Buffer.from(s, "base64url");
const handset = (host = "fcm.googleapis.com") => {
  const e = createECDH("prime256v1"); e.generateKeys(); const auth = randomBytes(16);
  return { secret: e.getPrivateKey(), auth, sub: { endpoint: `https://${host}/fcm/send/${randomUUID()}`, expirationTime: null, keys: { p256dh: e.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } } };
};
const shopName = async () => (await ownerDb.shop.findUniqueOrThrow({ where: { id: S.shopId } })).name;
type H = ReturnType<typeof handset>;
const allow = (path: string, h: H, headers: Record<string, string> = {}) => app.inject({ method: "POST", url: `${path}/notify`, headers, payload: h.sub });
const saved = (id: string) => ownerDb.orderPush.count({ where: { order_id: id } });

/** Stands in for Google's push service. */
const real = globalThis.fetch;
let sent: { url: string; init: RequestInit }[] = [];
let answers: (number | "hang" | "down")[] = [];
const until = async (n: number) => { for (let i = 0; i < 80 && sent.length < n; i++) await new Promise((r) => setTimeout(r, 50)); assert.equal(sent.length, n); await new Promise((r) => setTimeout(r, 100)); };
before(() => {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    const a = answers.shift() ?? 201;
    if (a === "down") throw new TypeError("fetch failed");
    if (a === "hang") return new Promise((_ok, no) => init.signal!.addEventListener("abort", () => no(new Error("timeout"))));
    return new Response(null, { status: a });
  }) as typeof fetch;
});
after(() => { globalThis.fetch = real; });
beforeEach(() => { sent = []; answers = []; });

describe("order ready notification", () => {
  it("encrypts as RFC 8291 says", () => {
    const secret = un("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"), auth = un("BTBZMqHH6r4Tts7J_aSIgg");
    const example = "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";
    assert.equal(decrypt(un(example), secret, auth), "When I grow up, I want to be a watermelon");
    const p256dh = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
    assert.equal(decrypt(encrypt("hello", { p256dh, auth: "BTBZMqHH6r4Tts7J_aSIgg" }), secret, auth), "hello");
  });

  it("posts only to the push services of real browsers", () => {
    for (const u of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://wns2-sg2p.notify.windows.com/w/?token=x"]) assert.ok(isPushService(u), u);
    for (const u of ["http://fcm.googleapis.com/x", "https://localhost/x", "https://169.254.169.254/x", "https://evil.com/fcm.googleapis.com", "https://fcm.googleapis.com.evil.com/x", "https://evilpush.apple.com/x", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x", "https://fcm.googleapis.com@evil.com/x", "x"]) assert.ok(!isPushService(u), u);
  });

  it("Ready and Call again each send one signed, encrypted message with nothing private in it; paying forgets the phone", async () => {
    const o = await placed("Sonam"), h = handset(), path = `/p/o/${o.public_id}`;
    assert.equal((await allow(path, h)).statusCode, 200);
    assert.equal((await allow(path, h)).statusCode, 200); // a repeated tap keeps one row
    assert.equal(await saved(o.id), 1);
    await step(o.id, "accept");
    assert.equal(sent.length, 0);
    await ready(o.id); await until(1);
    await ready(o.id); await new Promise((r) => setTimeout(r, 200));
    assert.equal(sent.length, 1); // Ready tapped twice notifies once
    const { url, init } = sent[0]!, hd = init.headers as Record<string, string>;
    assert.equal(url, h.sub.endpoint);
    assert.equal(decrypt(Buffer.from(init.body as Uint8Array), h.secret, h.auth), JSON.stringify({ u: path, s: await shopName() }));
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(hd.authorization!)!, [a, b, sig] = jwt!.split(".");
    const pub = un(k!), key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") } });
    assert.ok(verify("sha256", Buffer.from(`${a}.${b}`), { key, dsaEncoding: "ieee-p1363" }, un(sig!)));
    const claims = JSON.parse(un(b!).toString());
    assert.equal(claims.aud, "https://fcm.googleapis.com");
    assert.ok(claims.exp > Date.now() / 1000 && claims.exp < Date.now() / 1000 + 86400);
    assert.ok((await page(o.public_id)).includes(k!)); // the page signs up with the same key
    assert.equal((await call("POST", `/staff/orders/${o.id}/call`, worker)).statusCode, 200); await until(2);
    assert.equal((await pay(o.id)).statusCode, 200);
    assert.equal(await saved(o.id), 0);
  });

  it("forgets the phone however an order ends, and takes no phone for a finished order", async () => {
    const a = await placed("A"), b = await placed("B"), c = await placed("C");
    for (const o of [a, b, c]) assert.equal((await allow(`/p/o/${o.public_id}`, handset())).statusCode, 200);
    await step(a.id, "cancel", { reason: "test cancel" });
    assert.equal(await saved(a.id), 0);
    await step(b.id, "accept"); await pay(b.id);
    assert.equal(await saved(b.id), 1); // paid first, still cooking
    await ready(b.id); await step(b.id, "collect");
    assert.equal(await saved(b.id), 0);
    assert.equal((await app.inject({ method: "POST", url: `/p/o/${c.public_id}/cancel` })).statusCode < 400, true);
    assert.equal(await saved(c.id), 0);
    assert.equal((await allow(`/p/o/${a.public_id}`, handset())).statusCode, 409);
  });

  it("staff never wait for the phone network; a dead address is forgotten; a short failure is tried once more", async () => {
    const a = await placed("Slow"); await allow(`/p/o/${a.public_id}`, handset()); await step(a.id, "accept");
    answers = ["hang"];
    const t0 = Date.now(); assert.equal((await ready(a.id)).statusCode, 200); assert.ok(Date.now() - t0 < 2000);
    await until(1); await step(a.id, "cancel", { reason: "test cancel" });
    sent = [];
    const b = await placed("Gone"); await allow(`/p/o/${b.public_id}`, handset()); await step(b.id, "accept");
    answers = [410]; await ready(b.id); await until(1);
    assert.equal(await saved(b.id), 0);
    await step(b.id, "cancel", { reason: "test cancel" }); sent = [];
    const c = await placed("Again"); await allow(`/p/o/${c.public_id}`, handset()); await step(c.id, "accept");
    answers = ["down", 201]; await ready(c.id); await until(2);
    await step(c.id, "cancel", { reason: "test cancel" });
  });

  it("refuses other sites, strange addresses, broken keys and unknown orders", async () => {
    const o = await placed("Karma"), path = `/p/o/${o.public_id}`, h = handset();
    assert.equal((await allow(path, h, { origin: "https://evil.example", host: "menu.test" })).statusCode, 403);
    assert.equal((await allow(path, handset("evil.example"))).statusCode, 400);
    assert.equal((await allow(path, { ...h, sub: { ...h.sub, keys: { ...h.sub.keys, p256dh: Buffer.alloc(65, 4).toString("base64url") } } })).statusCode, 400);
    assert.equal((await allow(path, { ...h, sub: { ...h.sub, keys: { ...h.sub.keys, auth: "abc" } } })).statusCode, 400);
    assert.equal((await allow("/p/o/AAAAAAAAAAAA", h)).statusCode, 404);
    assert.equal(await saved(o.id), 0);
    await allow(path, h);
    assert.equal(await withTenant(N.shopId, (tx) => tx.orderPush.count()), 0); // another restaurant sees nothing
    assert.equal(await withTenant(S.shopId, (tx) => tx.orderPush.count()), 1);
    await step(o.id, "cancel", { reason: "test cancel" });
  });

  it("tables: only where the ring is on; elsewhere the page has nothing of it", async () => {
    const id = async (r: LightMyRequestResponse) => (await ownerDb.order.findUniqueOrThrow({ where: { public_id: r.json().public_id } })).id;
    const see = (r: LightMyRequestResponse) => app.inject({ method: "GET", url: `/order/${r.json().public_id}` });
    const n = await tableOrder(N.slug, nTable.token, N.itemId), p = await see(n);
    assert.doesNotMatch(p.body, /id="nt"|ring-sw/);
    assert.doesNotMatch(String(p.headers["content-security-policy"]), /worker-src/);
    assert.equal((await allow(`/order/${n.json().public_id}`, handset())).statusCode, 404);
    await operator({ ring_tables: true });
    const s = await tableOrder(S.slug, table.token, S.itemId), sid = await id(s), q = await see(s);
    assert.match(q.body, /id="nt"/);
    assert.match(String(q.headers["content-security-policy"]), /worker-src 'self'/);
    const h = handset();
    assert.equal((await allow(`/order/${s.json().public_id}`, h)).statusCode, 200);
    await move(sid, "pending", "preparing"); await ready(sid); await until(1);
    assert.equal(decrypt(Buffer.from(sent[0]!.init.body as Uint8Array), h.secret, h.auth), JSON.stringify({ u: `/order/${s.json().public_id}`, s: await shopName() }));
    assert.equal((await move(sid, "preparing", "served")).statusCode, 200);
    assert.equal(await saved(sid), 0);
    await operator({ ring_tables: false });
  });
});

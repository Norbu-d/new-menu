import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { prisma } from "../src/db/client.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { resetPickupLimits } from "../src/pickup/guest.js";
import { buildServer } from "../src/server.js";
import { addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
let S: Fixture, N: Fixture; // N: another shop, which must not notice
let worker: string;
let table: { id: string; token: string }, nTable: { id: string; token: string };

const PICKUP = "pickup-token-closed1";
const cookieOf = (r: LightMyRequestResponse, n: string) => (r.cookies as { name: string; value: string }[]).find((c) => c.name === n)!.value;
const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => app.inject({ method, url, headers: { authorization: `Bearer ${worker}` }, ...(payload ? { payload } : {}) });
const shut = (closed: boolean) => call("PUT", "/staff/shop/closed", { closed });
const menu = (f = S, t = table) => `/m/${f.slug}/t/${t.token}`;
const get = (url: string, cid?: string) => app.inject({ method: "GET", url, ...(cid ? { cookies: { cid } } : {}) });
const phone = async (url = menu()) => cookieOf(await get(url), "cid");
const order = (cid: string, o: { ref?: string; url?: string; item?: string; name?: string } = {}) =>
  app.inject({ method: "POST", url: `${o.url ?? menu()}/orders`, cookies: { cid }, payload: { client_ref: o.ref ?? randomUUID(), items: [{ item_id: o.item ?? S.itemId, qty: 1 }], ...(o.name ? { name: o.name } : { party: "join" }) } });

before(async () => {
  app = await buildServer();
  await app.ready();
  S = await createShop("3691");
  N = await createShop("1478");
  table = await addTable(S.shopId, "T1");
  nTable = await addTable(N.shopId, "T1");
  await ownerDb.pickupSettings.create({ data: { shop_id: S.shopId, enabled: true, token: PICKUP, screen_token: "screen-token-closed1" } });
  const owner = (await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: S.ownerEmail, password: S.ownerPassword } })).json().access_token;
  const dv = cookieOf(await app.inject({ method: "POST", url: "/auth/devices", headers: { authorization: `Bearer ${owner}` }, payload: { label: "Counter" } }), "dv");
  worker = (await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: S.pin } })).json().access_token;
});
beforeEach(async () => { resetRateLimits(); resetPickupLimits(); await ownerDb.shop.update({ where: { id: S.shopId }, data: { closed_at: null, tier: "full", status: "active" } }); });
after(async () => {
  await dropShop(S.shopId);
  await dropShop(N.shopId);
  await app.close();
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("closing the shop", () => {
  it("stops the table QR: no menu, no order, and both come back when it opens", async () => {
    const cid = await phone();
    const before = await ownerDb.order.count({ where: { shop_id: S.shopId } });
    assert.equal((await shut(true)).statusCode, 200);

    const page = await get(menu());
    assert.match(page.body, /We are <em>closed<\/em> now/);
    assert.doesNotMatch(page.body, /Ema Datshi|id="send"/);
    const r = await order(cid); // the menu was still open on this phone
    assert.equal(r.statusCode, 403);
    assert.equal(r.json().error.code, "SHOP_CLOSED");
    assert.equal(await ownerDb.order.count({ where: { shop_id: S.shopId } }), before);

    assert.equal((await shut(false)).json().closed_at, null);
    assert.match((await get(menu())).body, /Ema Datshi/);
    assert.equal((await order(cid)).statusCode, 201);
  });

  it("stops the pickup QR, but a guest still finds the order they sent before", async () => {
    const url = `/p/${S.slug}/${PICKUP}`;
    const cid = await phone(url), ref = randomUUID();
    const sent = await order(cid, { url, ref, name: "Dorji" });
    assert.equal(sent.statusCode, 201, sent.body);
    await shut(true);
    const mine = (await get(url, cid)).body;
    assert.match(mine, /closed/);
    assert.ok(mine.includes(`/p/o/${sent.json().public_id}`));
    assert.ok(!(await get(url)).body.includes("/p/o/"));
    assert.equal((await order(await phone(menu(N, nTable)), { url, name: "Pema" })).json().error.code, "SHOP_CLOSED");
    assert.equal((await order(cid, { url, ref, name: "Dorji" })).statusCode, 200); // the reply was lost: same order, not "closed"
    assert.doesNotMatch((await get(`/p/o/${sent.json().public_id}`)).body, /Order something else/);
  });

  it("keeps an open bill visible to the phone that ordered, and to nobody else", async () => {
    const cid = await phone(), ref = randomUUID();
    const sent = (await order(cid, { ref })).json();
    await shut(true);
    assert.match((await get(menu(), cid)).body, /bill so far/);
    assert.doesNotMatch((await get(menu())).body, /bill so far/);
    assert.equal((await order(cid, { ref })).json().public_id, sent.public_id);
    const status = (await get(`/order/${sent.public_id}`)).body;
    assert.match(status, /class="more c">We are closed for new orders/); // .more also keeps the page updating itself
    assert.doesNotMatch(status, /Order more/);
  });

  it("lets staff finish and sell as usual", async () => {
    const sent = (await order(await phone())).json();
    const { id } = await ownerDb.order.findUniqueOrThrow({ where: { public_id: sent.public_id } });
    await shut(true);
    for (const [from, to] of [["pending", "preparing"], ["preparing", "served"]]) {
      assert.equal((await call("POST", `/staff/orders/${id}/transition`, { action_id: randomUUID(), from, to })).statusCode, 200);
    }
    assert.equal((await call("POST", "/staff/counter-sales/quote", { items: [{ item_id: S.itemId, qty: 1 }] })).statusCode, 200);
  });

  it("tells every board since when, and a second tap does not move the time", async () => {
    const board = async () => (await call("GET", "/staff/snapshot")).json().closed_at;
    assert.equal(await board(), null);
    const at = (await shut(true)).json().closed_at;
    assert.ok(at);
    assert.equal((await shut(true)).json().closed_at, at);
    assert.equal(await board(), at);
  });

  it("is staff only, and touches only their own shop", async () => {
    assert.equal((await app.inject({ method: "PUT", url: "/staff/shop/closed", payload: { closed: true } })).statusCode, 401);
    await shut(true);
    assert.equal((await ownerDb.shop.findUniqueOrThrow({ where: { id: N.shopId } })).closed_at, null);
    assert.equal((await order(await phone(menu(N, nTable)), { url: menu(N, nTable), item: N.itemId })).statusCode, 201);
  });

  it("does not leave a shop stuck closed on a plan without the board", async () => {
    await shut(true);
    await ownerDb.shop.update({ where: { id: S.shopId }, data: { tier: "menu_only" } });
    assert.match((await get(menu())).body, /Ema Datshi/);
  });
});

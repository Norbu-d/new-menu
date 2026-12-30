import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { prisma } from "../src/db/client.js";
import { withTenant } from "../src/db/tenant.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { nameKey } from "../src/pickup/orders.js";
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
  return app.inject({ method: "POST", url: `/m/${slug}/t/${token}/orders`, cookies: { cid }, payload: { client_ref: randomUUID(), items: [{ item_id, qty: 1 }], party: "join" } });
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

describe("pickup orders: names", () => {
  it("one name can be on only one active order; case, spaces and dashes do not get around it", async () => {
    const a = await placed("Dorji");
    for (const n of ["dorji", " DORJI ", "Dor-ji"]) {
      const r = await order(n);
      assert.equal(r.statusCode, 409, n);
      assert.equal(r.json().error.code, "NAME_TAKEN");
      assert.equal(nameKey(r.json().error.suggestion), "dorji2");
    }
    const b = await placed("Dorji 2");
    assert.equal((await order("Dorji")).json().error.suggestion, "Dorji 3");
    for (const o of [a, b]) assert.equal((await step(o.id, "cancel", { reason: "test cancel" })).statusCode, 200);
  });

  it("20 guests asking for one name at the same moment: exactly one gets it", async () => {
    resetPickupLimits();
    const phones = await Promise.all(Array.from({ length: 20 }, phone));
    const rs = await Promise.all(phones.map((cid) => order("Karma", { cid })));
    assert.equal(rs.filter((r) => r.statusCode === 201).length, 1);
    assert.equal(rs.filter((r) => r.statusCode === 409 && r.json().error.code === "NAME_TAKEN").length, 19);
    const o = await row(rs.find((r) => r.statusCode === 201)!);
    await step(o.id, "cancel", { reason: "test cancel" });
  });

  it("refuses empty, long and strange names, takes Dzongkha, and never shows a name as HTML", async () => {
    for (const n of ["", "   ", "x".repeat(21), "<b>x</b>", "a\u202Eb", "😀"]) assert.equal((await order(n)).statusCode, 400, JSON.stringify(n));
    const o = await placed("རྡོ་རྗེ".replace(/་/g, " "));
    await step(o.id, "cancel", { reason: "test cancel" });
    const q = await placed("O'Neil");
    assert.ok((await page(q.public_id)).includes("O&#39;Neil"));
    await step(q.id, "cancel", { reason: "test cancel" });
  });

  it("the same order sent twice after a lost reply is one order", async () => {
    const cid = await phone(), ref = randomUUID();
    const a = await order("Pema", { cid, ref }), b = await order("Pema", { cid, ref });
    assert.deepEqual([a.statusCode, b.statusCode], [201, 200]);
    assert.equal(a.json().public_id, b.json().public_id);
    assert.match((await app.inject({ method: "GET", url: P(), cookies: { cid } })).body, /class="card mine[^]*Pema/); // scanning again finds it
    assert.doesNotMatch((await app.inject({ method: "GET", url: P() })).body, /class="card mine/); // another phone does not see it
    await step((await row(a)).id, "cancel", { reason: "test cancel" });
  });
});

describe("pay at pickup (the default)", () => {
  it("accept, ready, paid: the phone is called, the receipt has a serial and the name, and the name is free", async () => {
    const o = await placed("Sonam");
    assert.doesNotMatch(await screen(), /Sonam/); // nobody has accepted it yet
    assert.equal((await ready(o.id)).json().error.code, "NOT_ACCEPTED");
    assert.equal((await step(o.id, "accept")).statusCode, 200);
    assert.equal((await step(o.id, "accept")).json().replay, true);
    assert.match(await screen(), /Preparing[^]*Sonam[^]*Ready, please collect/);
    assert.doesNotMatch(await page(o.public_id), /id="call"/);
    assert.equal((await ready(o.id)).statusCode, 200);
    assert.match(await page(o.public_id), /id="call" data-calls="1" data-who="Sonam"[^>]*data-until="paid"[^]*Come pick up your order at the counter/);
    assert.match(await screen(), /Ready, please collect[^]*Sonam/);
    await ready(o.id); // a repeated tap does not ring again
    assert.match(await page(o.public_id), /data-calls="1"/);
    await call("POST", `/staff/orders/${o.id}/call`, worker);
    assert.match(await page(o.public_id), /data-calls="2"/);
    assert.equal((await order("Sonam")).statusCode, 409); // still waiting at the counter

    assert.equal((await step(o.id, "collect")).json().error.code, "NOT_PAID");
    assert.equal((await pay(o.id, "1.00")).json().error.code, "PRICE_CHANGED");
    const p = await pay(o.id);
    assert.equal(p.statusCode, 200, p.body);
    assert.equal(p.json().collected, true);
    assert.equal(p.json().document.kind, "tax_invoice");
    assert.equal(p.json().document.pickup, `#${o.short_code} Sonam`);
    const again = await pay(o.id);
    assert.deepEqual([again.json().replay, again.json().document.number], [true, p.json().document.number]);
    const done = await ownerDb.order.findUniqueOrThrow({ where: { id: o.id }, include: { session: true } });
    assert.deepEqual([done.status, done.session.status, done.session.total.toFixed(2)], ["served", "paid", "180.00"]);
    assert.doesNotMatch(await screen(), /Sonam/);
    assert.match(await page(o.public_id), /Collected/);
    await placed("Sonam"); // free again
  });

  it("many pickup bills are open at once, while a table still has one", async () => {
    await placed("Tashi"); await placed("Deki"); await placed("Ugyen");
    assert.ok((await ownerDb.tableSession.count({ where: { shop_id: S.shopId, status: "open", is_pickup: true } })) >= 3);
    const a = await row(await tableOrder(S.slug, table.token, S.itemId)), b = await row(await tableOrder(S.slug, table.token, S.itemId));
    assert.equal(a.session_id, b.session_id);
    await assert.rejects(ownerDb.tableSession.create({ data: { shop_id: S.shopId, table_id: a.table_id } }), /Unique constraint/);
    const s = await board();
    assert.deepEqual(s.orders.map((x: { table: string }) => x.table), ["T1", "T1"]);
    assert.ok(s.sessions.every((x: { table: string }) => x.table === "T1"));
    assert.ok(["Tashi", "Deki", "Ugyen"].every((n) => s.pickup.orders.some((x: { name: string }) => x.name === n)));
    for (const x of [a, b]) await move(x.id, "pending", "cancelled");
    await call("POST", `/staff/sessions/${a.session_id}/void`, worker, {});
  });
});

describe("pay first", () => {
  before(async () => { assert.equal((await settings({ pay_first: true })).json().pay_first, true); });
  after(async () => { await settings({ pay_first: false }); });

  it("the kitchen cannot start before the payment; after it the order runs to Collected", async () => {
    const o = await placed("Kinley");
    assert.match(await page(o.public_id), /Pay Nu 180 at the counter/);
    assert.equal((await step(o.id, "accept")).json().error.code, "NOT_PAID");
    assert.equal((await move(o.id, "pending", "preparing")).json().error.code, "PICKUP_ORDER"); // no way around it on the table routes
    const p = await pay(o.id, "180.00", "online");
    assert.deepEqual([p.statusCode, p.json().collected], [200, false]);
    assert.equal((await app.inject({ method: "POST", url: `/p/o/${o.public_id}/cancel`, payload: {} })).statusCode, 409);
    assert.equal((await step(o.id, "cancel", { reason: "test cancel" })).json().error.code, "ALREADY_PAID");
    for (const r of [await step(o.id, "accept"), await ready(o.id), await step(o.id, "collect")]) assert.equal(r.statusCode, 200, r.body);
    assert.equal((await ownerDb.order.findUniqueOrThrow({ where: { id: o.id } })).status, "served");
  });

  it("a paid order can be cancelled only after the owner refunds it", async () => {
    const o = await placed("Jigme");
    await pay(o.id);
    assert.equal((await call("POST", `/owner/sessions/${o.session_id}/credit-note`, owner, { reason: "kitchen ran out" })).statusCode, 201);
    assert.equal((await step(o.id, "cancel", { reason: "kitchen ran out" })).statusCode, 200);
    await placed("Jigme");
  });
});

describe("money and stock", () => {
  it("pickup sales are in the day's revenue and cash check, not in counter sales; a no-show is a late cancel", async () => {
    const before = (await call("GET", "/owner/reconcile", owner)).json(), fraudBefore = (await call("GET", "/owner/fraud", owner)).json();
    const o = await placed("Yeshey"), gone = await placed("Nobody");
    for (const x of [o, gone]) { await step(x.id, "accept"); await ready(x.id); }
    await pay(o.id);
    assert.equal((await step(gone.id, "cancel", { reason: "Nobody came to collect it" })).statusCode, 200);
    const now = (await call("GET", "/owner/reconcile", owner)).json(), fraud = (await call("GET", "/owner/fraud", owner)).json();
    assert.equal(Number(now.billed.cash) - Number(before.billed.cash), 180);
    assert.deepEqual(now.counter_sales, before.counter_sales);
    assert.equal(fraud.cancellations_after_accept.length - fraudBefore.cancellations_after_accept.length, 1);
    assert.equal((await ownerDb.tableSession.findUniqueOrThrow({ where: { id: gone.session_id } })).status, "void");
  });

  it("counter sales still work beside pickup, on their own hidden table", async () => {
    const r = await call("POST", "/staff/counter-sales", worker, { client_ref: randomUUID(), items: [{ item_id: coke, qty: 1 }], expected_total: "60.00", payment_method: "cash" });
    assert.equal(r.statusCode, 201, r.body);
    const hidden = await ownerDb.table.findMany({ where: { shop_id: S.shopId, is_counter: true }, orderBy: { is_pickup: "asc" } });
    assert.deepEqual(hidden.map((t) => [t.is_pickup, t.active]), [[false, false], [true, false]]);
    assert.deepEqual((await call("GET", "/owner/tables", owner)).json().tables.map((t: { label: string }) => t.label), ["T1"]);
  });

  it("a cancelled order gives its stock back and closes its bill, whoever cancels it", async () => {
    await call("PUT", `/owner/menu/${coke}/stock`, owner, { set: 5 });
    const left = async () => (await ownerDb.menuItem.findUniqueOrThrow({ where: { id: coke } })).stock_count;
    const items = [{ item_id: coke, qty: 2 }];
    const a = await row(await order("Guest", { items }));
    assert.equal(await left(), 3);
    assert.equal((await app.inject({ method: "POST", url: `/p/o/${a.public_id}/cancel`, payload: {} })).statusCode, 200);
    const b = await row(await order("Owner", { items }));
    assert.equal((await call("POST", `/staff/orders/${b.id}/transition`, owner, { action_id: randomUUID(), from: "pending", to: "cancelled", reason: "test cancel" })).statusCode, 200);
    const c = await row(await order("Lines", { items }));
    assert.equal((await call("POST", `/staff/orders/${c.id}/lines/${c.items[0]!.id}/remove`, owner, { action_id: randomUUID(), qty: 2, reason: "none left" })).statusCode, 200);
    assert.equal(await left(), 5);
    for (const o of [a, b, c]) assert.equal((await ownerDb.tableSession.findUniqueOrThrow({ where: { id: o.session_id } })).status, "void");
  });
});

describe("calling tables", () => {
  it("off: refused, and the table's page has no ring. On: the phone that ordered is called", async () => {
    const o = await row(await tableOrder(S.slug, table.token, S.itemId));
    const see = async () => (await app.inject({ method: "GET", url: `/order/${o.public_id}` })).body;
    await move(o.id, "pending", "preparing");
    assert.equal((await ready(o.id)).json().error.code, "RING_OFF");
    const menu = async () => (await app.inject({ method: "GET", url: `/m/${S.slug}/t/${table.token}` })).body;
    assert.doesNotMatch(await see(), /rg-b|audioSession/);
    assert.doesNotMatch(await menu(), /ring-wait/);
    assert.doesNotMatch(await screen(), /Table T1/);
    await operator({ ring_tables: true });
    assert.match(await see(), /rg-b/);
    assert.match(await menu(), /ring-wait/); // back on the menu, the tab still watches the waiting order
    const other = await row(await tableOrder(S.slug, table.token, coke)); // a second phone at the same table
    assert.equal((await ready(o.id)).statusCode, 200);
    assert.match(await see(), /id="call" data-calls="1" data-who="Table T1"[^>]*data-until="collected"/);
    assert.doesNotMatch((await app.inject({ method: "GET", url: `/order/${other.public_id}` })).body, /id="call"/);
    assert.match(await screen(), /Ready, please collect[^]*Table T1/);
    assert.ok((await board()).pickup.table_calls[o.id]);
    assert.equal((await move(o.id, "preparing", "served")).statusCode, 200); // Collected; the bill stays on the table
    assert.doesNotMatch(await see(), /id="call"/);
    await move(other.id, "pending", "cancelled");
    assert.equal((await call("POST", `/staff/sessions/${o.session_id}/close`, worker, { payment_method: "cash" })).statusCode, 200);
    await operator({ ring_tables: false });
  });
});

describe("turned off by the super admin with orders open", () => {
  it("takes no new pickup order, and every open one is still called, paid and collected", async () => {
    const later = await placed("Karma"), paid = await placed("Pema"), cid = await phone();
    assert.equal((await pay(paid.id)).statusCode, 200); // paid already, and not made yet
    await operator({ enabled: false });
    assert.equal((await order("Late", { cid })).json().error.code, "PICKUP_OFF");
    const menu = await app.inject({ method: "GET", url: P() });
    assert.equal(menu.statusCode, 503);
    assert.match(menu.body, /order at the counter/);
    assert.equal((await call("GET", "/owner/pickup/poster", owner)).statusCode, 404);
    assert.deepEqual((await call("GET", "/owner/pickup", owner)).json(), { enabled: false });
    const names = (await board()).pickup.orders.filter((o: { status: string }) => o.status === "pending").map((o: { name: string }) => o.name);
    assert.ok(names.includes("Karma") && names.includes("Pema"), names.join());
    for (const o of [later, paid]) {
      assert.equal((await step(o.id, "accept")).statusCode, 200);
      assert.equal((await ready(o.id)).statusCode, 200);
      assert.match(await page(o.public_id), /id="call"/);
      assert.match(await screen(), new RegExp(o === later ? "Karma" : "Pema"));
    }
    assert.equal((await pay(later.id)).json().collected, true);
    assert.equal((await step(paid.id, "collect")).statusCode, 200);
    for (const o of [later, paid]) assert.doesNotMatch(await page(o.public_id), /id="call"/);
    await ownerDb.order.updateMany({ where: { shop_id: S.shopId, status: { in: ["pending", "preparing"] } }, data: { status: "served", completed_at: new Date() } });
    assert.equal("pickup" in (await board()), false, "once all are finished the board is as before");
    await operator({ enabled: true });
    assert.equal((await order("Late", { cid })).statusCode, 201);
  });

  it("a table that is being called when the ring goes off is still called until staff finish", async () => {
    await operator({ ring_tables: true });
    const o = await row(await tableOrder(S.slug, table.token, S.itemId));
    await move(o.id, "pending", "preparing");
    assert.equal((await ready(o.id)).statusCode, 200);
    await operator({ ring_tables: false });
    const see = async () => (await app.inject({ method: "GET", url: `/order/${o.public_id}` })).body;
    assert.match(await see(), /id="call"/);
    assert.ok((await board()).pickup.table_calls[o.id]);
    assert.equal((await call("POST", `/staff/orders/${o.id}/call`, worker)).statusCode, 200);
    assert.equal((await move(o.id, "preparing", "served")).statusCode, 200);
    assert.doesNotMatch(await see(), /id="call"/);
    assert.equal((await call("POST", `/staff/sessions/${o.session_id}/close`, worker, { payment_method: "cash" })).statusCode, 200);
  });
});

describe("live pings", () => {
  it("a guest's phone hears about its own order only", async () => {
    await app.listen({ port: 0, host: "127.0.0.1" });
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    const a = await placed("Ping"), b = await placed("Pong");
    const ctl = new AbortController();
    const heard = { a: 0, b: 0 };
    const listen = async (key: "a" | "b", id: string) => {
      const r = await fetch(`${base}/p/o/${id}/live`, { signal: ctl.signal });
      const reader = r.body!.getReader(), dec = new TextDecoder();
      void (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) return; heard[key] += dec.decode(value).split("data: changed").length - 1; } } catch { /* aborted */ } })();
    };
    await listen("a", a.public_id); await listen("b", b.public_id);
    await step(a.id, "accept"); await ready(a.id);
    await new Promise((r) => setTimeout(r, 200));
    ctl.abort();
    assert.deepEqual(heard, { a: 2, b: 0 });
  });
});

describe("a restaurant without pickup", () => {
  it("has no pickup pages, no pickup on its board, and cannot turn it on itself", async () => {
    assert.equal((await app.inject({ method: "GET", url: `/p/${N.slug}/pickup-token-000001` })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: `/p/${N.slug}/screen/screen-token-000001` })).statusCode, 404);
    assert.deepEqual((await call("GET", "/owner/pickup", nOwner)).json(), { enabled: false });
    assert.equal((await call("PATCH", "/owner/pickup", nOwner, { pay_first: true })).statusCode, 404);
    assert.equal((await call("PATCH", "/owner/pickup", owner, { ring_tables: true })).statusCode, 400);
    assert.equal((await call("PATCH", "/owner/pickup", owner, { pay_first: false, ring_tables: true })).statusCode, 400);
    assert.equal((await call("PATCH", "/owner/pickup", owner, { enabled: true })).statusCode, 400);
    assert.equal("pickup" in (await call("GET", "/staff/snapshot", nOwner)).json(), false);
    const o = await tableOrder(N.slug, nTable.token, N.itemId);
    assert.doesNotMatch((await app.inject({ method: "GET", url: `/order/${o.json().public_id}` })).body, /rg-b|audioSession/);
    await assert.rejects(withTenant(N.shopId, (tx) => tx.$executeRaw`INSERT INTO pickup_settings (shop_id, enabled, token, screen_token) VALUES (${N.shopId}::uuid, true, 'x', 'y')`), /permission denied/i);
    await assert.rejects(withTenant(S.shopId, (tx) => tx.$executeRaw`UPDATE pickup_settings SET enabled = false`), /permission denied/i);
    await assert.rejects(withTenant(S.shopId, (tx) => tx.$executeRaw`UPDATE pickup_settings SET ring_tables = true`), /permission denied/i);
  });

  it("one shop cannot touch another shop's pickup orders", async () => {
    const o = await placed("Mine");
    assert.equal((await call("POST", `/staff/pickup/${o.id}/accept`, nOwner)).statusCode, 404);
    assert.equal((await call("POST", `/staff/orders/${o.id}/ready`, nOwner)).statusCode, 404);
  });

  it("a paused shop takes no new pickup orders; a new code stops the old one", async () => {
    await ownerDb.shop.update({ where: { id: S.shopId }, data: { status: "suspended" } });
    assert.equal((await app.inject({ method: "GET", url: P() })).statusCode, 503);
    await ownerDb.shop.update({ where: { id: S.shopId }, data: { status: "active" } });
    assert.equal((await call("POST", "/owner/pickup/new-code", owner)).statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: P() })).statusCode, 404);
    assert.equal((await call("GET", "/owner/pickup/poster", owner)).statusCode, 200);
  });
});

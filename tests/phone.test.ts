import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { prisma } from "../src/db/client.js";
import { buildServer } from "../src/server.js";
import { addItem, addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
let S: Fixture, N: Fixture; // S takes phone orders, N does not
let owner: string, worker: string, nOwner: string;
let t1: { id: string; token: string }, t2: { id: string; token: string };
let coke: string;

const MIN = 60_000;
const cookieOf = (r: LightMyRequestResponse, n: string) => (r.cookies as { name: string; value: string }[]).find((c) => c.name === n)!.value;
const call = (method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) => app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
const inMin = (n: number) => new Date(Date.now() + n * MIN).toISOString();
const body = (o: object = {}) => ({ kind: "collect", name: "Dorji", phone: "17 12 34 56", due_at: inMin(120), ring_before: 30, items: [{ item_id: S.itemId, qty: 2, note: "less chilli" }], ...o });
const save = (o: object = {}, id: string = randomUUID(), token = worker) => call("PUT", `/staff/phone-orders/${id}`, token, body(o)).then((r) => ({ id, r }));
const saved = async (o: object = {}) => { const { id, r } = await save(o); assert.equal(r.statusCode, 200, r.body); return id; };
const start = (id: string, b: object = {}) => call("POST", `/staff/phone-orders/${id}/start`, worker, b);
const started = async (o: object = {}) => { const id = await saved(o); const r = await start(id); assert.equal(r.statusCode, 200, r.body); return r.json().order_id as string; };
const seat = (orderId: string, b: object) => call("POST", `/staff/orders/${orderId}/seat`, worker, b);
const board = async (token = worker) => (await call("GET", "/staff/snapshot", token)).json();
const order = (id: string) => ownerDb.order.findUniqueOrThrow({ where: { id }, include: { session: true, pickup: true, items: true, table: true, events: { orderBy: { created_at: "asc" } } } });
const guest = async (token: string, party?: string) => {
  const cid = cookieOf(await app.inject({ method: "GET", url: `/m/${S.slug}/t/${token}` }), "cid");
  return app.inject({ method: "POST", url: `/m/${S.slug}/t/${token}/orders`, cookies: { cid }, payload: { client_ref: randomUUID(), items: [{ item_id: coke, qty: 1 }], ...(party ? { party } : {}) } });
};
const code = (r: LightMyRequestResponse) => r.json().error.code;
const feature = (on: boolean) => ownerDb.pickupSettings.update({ where: { shop_id: S.shopId }, data: { phone_orders: on } });

before(async () => {
  app = await buildServer();
  await app.ready();
  S = await createShop("2580");
  N = await createShop("9753");
  t1 = await addTable(S.shopId, "T1");
  t2 = await addTable(S.shopId, "T2");
  coke = await addItem(S.shopId, "Coke", "60.00", { category: "Drinks" });
  await ownerDb.pickupSettings.create({ data: { shop_id: S.shopId, phone_orders: true, token: `p-${S.slug}`, screen_token: `screen-${S.slug}` } });
  for (const f of [S, N]) await ownerDb.invoiceCounter.create({ data: { shop_id: f.shopId } });
  const login = async (f: Fixture) => (await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: f.ownerEmail, password: f.ownerPassword } })).json().access_token as string;
  owner = await login(S);
  nOwner = await login(N);
  const dv = cookieOf(await call("POST", "/auth/devices", owner, { label: "Counter" } as object), "dv");
  worker = (await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: S.pin } })).json().access_token;
});
after(async () => {
  await dropShop(S.shopId);
  await dropShop(N.shopId);
  await app.close();
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("phone orders: waiting", () => {
  it("waits with its time and the kitchen's time, and is not an order yet", async () => {
    const orders = await ownerDb.order.count({ where: { shop_id: S.shopId } });
    const due = inMin(120);
    const id = await saved({ due_at: due, note: "6 people" });
    const o = (await board()).phone.orders.find((x: { id: string }) => x.id === id);
    assert.equal(o.phone.due_at, due);
    assert.equal(Date.parse(due) - Date.parse(o.created_at), 30 * MIN);
    assert.deepEqual([o.name, o.phone.phone, o.phone.note, o.items[0].qty, o.items[0].note], ["Dorji", "17 12 34 56", "6 people", 2, "less chilli"]);
    assert.equal(await ownerDb.order.count({ where: { shop_id: S.shopId } }), orders);
    assert.equal(await ownerDb.tableSession.count({ where: { shop_id: S.shopId } }), 0);
  });

  it("saving the same one again changes it instead of making a second one", async () => {
    const id = await saved();
    assert.equal((await save({ name: "Pema", items: [{ item_id: coke, qty: 3 }] }, id)).r.statusCode, 200);
    const rows = (await board()).phone.orders.filter((x: { id: string }) => x.id === id);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].name, rows[0].items[0].qty, rows[0].items[0].drink], ["Pema", 3, true]);
  });

  it("refuses a past time, a far day, no dishes, a bad number and a dish that is not on this menu", async () => {
    assert.equal(code((await save({ due_at: inMin(-30) })).r), "TIME_PASSED");
    assert.equal(code((await save({ due_at: inMin(61 * 24 * 60) })).r), "TOO_FAR");
    assert.equal((await save({ items: [] })).r.statusCode, 400);
    assert.equal((await save({ phone: "call me" })).r.statusCode, 400);
    assert.equal(code((await save({ items: [{ item_id: N.itemId, qty: 1 }] })).r), "ITEM_NOT_FOUND");
  });

  it("an order whose time has passed can still have its dishes changed", async () => {
    const id = await saved();
    const due = new Date(Date.now() - 60 * MIN);
    await ownerDb.phoneOrder.update({ where: { id }, data: { due_at: due } });
    assert.equal((await save({ due_at: due.toISOString(), items: [{ item_id: coke, qty: 1 }] }, id)).r.statusCode, 200);
  });

  it("another restaurant neither sees nor touches it, and one without the feature has no Phone tab", async () => {
    const id = await saved();
    assert.equal((await board(nOwner)).phone, undefined);
    assert.equal((await call("POST", `/staff/phone-orders/${id}/start`, nOwner, {})).statusCode, 404);
    assert.equal((await call("POST", `/staff/phone-orders/${id}/cancel`, nOwner, { reason: "nobody came" })).statusCode, 404);
    assert.equal(code((await save({}, randomUUID(), nOwner)).r), "PHONE_OFF");
  });

  it("switched off: nothing new, but what waits can still be started", async () => {
    const id = await saved();
    await feature(false);
    try {
      assert.equal(code((await save()).r), "PHONE_OFF");
      const b = await board();
      assert.equal(b.phone.enabled, false);
      assert.ok(b.pickup, "the board still has its collect lane");
      assert.equal((await start(id)).statusCode, 200);
    } finally { await feature(true); }
  });

  it("cancelled before cooking: no order is made, and the owner sees the reason", async () => {
    const id = await saved({ name: "Karma" });
    const cancel = (b: object) => call("POST", `/staff/phone-orders/${id}/cancel`, worker, b);
    assert.equal((await cancel({ reason: "" })).statusCode, 400);
    assert.equal((await cancel({ reason: "Nobody came" })).statusCode, 200);
    assert.equal((await cancel({ reason: "Nobody came" })).json().replay, true);
    assert.equal(code(await start(id)), "STALE");
    assert.equal(code((await save({}, id)).r), "STALE");
    const seen = (await call("GET", "/owner/fraud", owner)).json().phone_cancelled.find((c: { name: string }) => c.name === "Karma");
    assert.deepEqual([seen.reason, seen.what.startsWith("2 Ema Datshi")], ["Nobody came", true]);
  });

  it("erases phone numbers 30 days after an order is finished with, and keeps the rest", async () => {
    const [old, recent] = [await saved(), await saved()];
    for (const [id, days] of [[old, 31], [recent, 29]] as const) {
      await call("POST", `/staff/phone-orders/${id}/cancel`, worker, { reason: "Nobody came" });
      await ownerDb.phoneOrder.update({ where: { id }, data: { closed_at: new Date(Date.now() - days * 24 * 60 * MIN) } });
    }
    await saved();
    const number = async (id: string) => (await ownerDb.phoneOrder.findUniqueOrThrow({ where: { id } })).phone;
    assert.equal(await number(old), null);
    assert.equal(await number(recent), "17 12 34 56");
  });
});

describe("phone orders: to collect", () => {
  it("started twice at once makes one order, already cooking, in the caller's name", async () => {
    const id = await saved({ name: "Sonam" });
    const all = await Promise.all([start(id), start(id), start(id)]);
    assert.deepEqual(all.map((r) => r.statusCode), [200, 200, 200]);
    assert.equal(new Set(all.map((r) => r.json().order_id)).size, 1);
    const o = await order(all[0]!.json().order_id);
    assert.deepEqual([o.status, o.pickup!.name, o.items[0]!.qty, o.items[0]!.note], ["preparing", "Sonam", 2, "less chilli"]);
    assert.deepEqual(o.events.map((e) => e.to_status), ["pending", "preparing"]);
    const b = await board();
    assert.ok(!b.phone.orders.some((x: { id: string }) => x.id === id));
    assert.equal(b.pickup.orders.find((x: { id: string }) => x.id === o.id).phone.kind, "collect");
  });

  it("is called and paid like any pickup order", async () => {
    const id = await started({ name: "Tashi" });
    assert.equal((await call("POST", `/staff/orders/${id}/ready`, worker)).statusCode, 200);
    const r = await call("POST", `/staff/pickup/${id}/pay`, worker, { payment_method: "cash", expected_total: "360.00" });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().collected, true);
  });

  it("a name that is in use gets a number; the shop's pay-first rule does not hold it back", async () => {
    await ownerDb.pickupSettings.update({ where: { shop_id: S.shopId }, data: { pay_first: true } });
    try {
      await started({ name: "Ugyen" });
      const o = await order(await started({ name: "ugyen" }));
      assert.deepEqual([o.pickup!.name, o.status], ["ugyen 2", "preparing"]);
    } finally { await ownerDb.pickupSettings.update({ where: { shop_id: S.shopId }, data: { pay_first: false } }); }
  });

  it("sold out when it is time: it stays waiting, and nothing is half made", async () => {
    const id = await saved({ items: [{ item_id: coke, qty: 1 }] });
    await ownerDb.menuItem.update({ where: { id: coke }, data: { available: false } });
    try {
      const sessions = await ownerDb.tableSession.count({ where: { shop_id: S.shopId } });
      assert.equal(code(await start(id)), "ITEM_UNAVAILABLE");
      assert.equal(await ownerDb.tableSession.count({ where: { shop_id: S.shopId } }), sessions);
      assert.equal((await ownerDb.phoneOrder.findUniqueOrThrow({ where: { id } })).status, "waiting");
    } finally { await ownerDb.menuItem.update({ where: { id: coke }, data: { available: true } }); }
  });

  it("uses the price on the day it is cooked, and counts stock only then", async () => {
    const dish = await addItem(S.shopId, "Momo", "100.00");
    await ownerDb.menuItem.update({ where: { id: dish }, data: { stock_count: 5 } });
    const id = await saved({ items: [{ item_id: dish, qty: 2 }] });
    assert.equal((await ownerDb.menuItem.findUniqueOrThrow({ where: { id: dish } })).stock_count, 5);
    await ownerDb.menuItem.update({ where: { id: dish }, data: { price: "120.00" } });
    const o = await order((await start(id)).json().order_id);
    assert.equal(o.items[0]!.line_total.toFixed(2), "240.00");
    assert.equal((await ownerDb.menuItem.findUniqueOrThrow({ where: { id: dish } })).stock_count, 3);
  });
});

describe("phone orders: eating in", () => {
  const eat = { kind: "eat_in", name: "Pema" };

  it("cooks before they arrive, then moves to the table's bill, and what they order there joins it", async () => {
    const id = await started({ ...eat, note: "window seat" });
    const own = (await order(id)).session_id;
    for (const r of [await call("POST", `/staff/orders/${id}/ready`, worker), await call("POST", `/staff/pickup/${id}/pay`, worker, { payment_method: "cash", expected_total: "360.00" })]) assert.equal(code(r), "NEEDS_TABLE");
    assert.ok(!(await app.inject({ method: "GET", url: `/p/${S.slug}/screen/screen-${S.slug}` })).body.includes("Pema"), "not called to the counter");

    assert.equal((await seat(id, { table_id: t1.id })).statusCode, 200);
    assert.equal((await seat(id, { table_id: t1.id })).json().replay, true);
    assert.equal(code(await seat(id, { table_id: t2.id })), "STALE");
    const o = await order(id);
    assert.deepEqual([o.table.label, o.pickup, o.session.status, o.session.is_pickup], ["T1", null, "open", false]);
    assert.equal((await ownerDb.tableSession.findUniqueOrThrow({ where: { id: own } })).status, "void");
    assert.equal(code(await guest(t1.token)), "WHOSE_BILL");
    assert.equal((await guest(t1.token, "join")).statusCode, 201);

    const b = await board();
    assert.deepEqual(b.orders.find((x: { id: string }) => x.id === id).phone, { name: "Pema", note: "window seat" });
    const bill = b.sessions.find((x: { id: string }) => x.id === o.session_id);
    assert.deepEqual([bill.table, bill.orders, bill.total_so_far], ["T1", 2, "420.00"]);

    for (const x of bill.order_list) {
      const from = x.status as string;
      if (from === "pending") await call("POST", `/staff/orders/${x.id}/transition`, worker, { action_id: randomUUID(), from, to: "preparing" });
      assert.equal((await call("POST", `/staff/orders/${x.id}/transition`, worker, { action_id: randomUUID(), from: "preparing", to: "served" })).statusCode, 200);
    }
    const paid = await call("POST", `/staff/sessions/${o.session_id}/close`, worker, { payment_method: "cash" });
    assert.equal(paid.statusCode, 200, paid.body);
    assert.equal(paid.json().document.total, "420.00");
  });

  it("arriving before it is cooked: starts on the table at once", async () => {
    const r = await start(await saved(eat), { table_id: t2.id });
    assert.equal(r.statusCode, 200, r.body);
    const o = await order(r.json().order_id);
    assert.deepEqual([o.table.label, o.status, o.pickup], ["T2", "preparing", null]);
  });

  it("a table with an unpaid bill: staff say whose it is, and nothing happens before that", async () => {
    const first = (await ownerDb.tableSession.findFirstOrThrow({ where: { shop_id: S.shopId, table_id: t2.id, status: "open" } })).id;
    const waiting = await saved(eat);
    assert.equal(code(await start(waiting, { table_id: t2.id })), "WHOSE_BILL");
    assert.equal((await ownerDb.phoneOrder.findUniqueOrThrow({ where: { id: waiting } })).status, "waiting");
    const joined = await start(waiting, { table_id: t2.id, party: "join" });
    assert.equal((await order(joined.json().order_id)).session_id, first);

    const cooking = await started(eat);
    assert.equal(code(await seat(cooking, { table_id: t2.id })), "WHOSE_BILL");
    assert.equal((await seat(cooking, { table_id: t2.id, party: "new" })).statusCode, 200);
    assert.notEqual((await order(cooking)).session_id, first);
    assert.ok((await ownerDb.tableSession.findUniqueOrThrow({ where: { id: first } })).set_aside_at);
  });

  it("only guests who eat in get a table, and only at a real one", async () => {
    assert.equal((await seat(await started({ name: "Deki" }), { table_id: t1.id })).statusCode, 404);
    assert.equal(code(await start(await saved({ name: "Deki" }), { table_id: t1.id })), "NOT_EATING_IN");
    const hidden = await ownerDb.table.findFirstOrThrow({ where: { shop_id: S.shopId, is_pickup: true } });
    assert.equal((await seat(await started({ ...eat, name: "Choki" }), { table_id: hidden.id })).statusCode, 404);
  });

  it("nobody came after cooking started: counted as a late cancellation", async () => {
    const id = await started({ ...eat, name: "Rinzin" });
    assert.equal((await call("POST", `/staff/pickup/${id}/cancel`, worker, { reason: "Nobody came" })).statusCode, 200);
    const late = (await call("GET", "/owner/fraud", owner)).json().cancellations_after_accept;
    assert.ok(late.some((c: { reason: string; value: string }) => c.reason === "Nobody came" && c.value === "360.00"));
    assert.equal((await order(id)).session.status, "void");
  });
});

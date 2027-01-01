import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { prisma } from "../src/db/client.js";
import { isDrinkSection } from "../src/menu/drinks.js";
import { buildServer } from "../src/server.js";
import { addItem, addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
let S: Fixture, N: Fixture; // S has it on, N has never touched it
let owner: string, worker: string, nOwner: string;
let table: { id: string; token: string }, tn = 0;
let beer: string, momo: string;

const cookieOf = (r: LightMyRequestResponse, n: string) => (r.cookies as { name: string; value: string }[]).find((c) => c.name === n)!.value;
const call = (method: "GET" | "POST" | "PATCH", url: string, token: string, payload?: object) => app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
const code = (r: LightMyRequestResponse) => r.json().error.code;
const menu = (cid?: string, t = table, slug = S.slug) => app.inject({ method: "GET", url: `/m/${slug}/t/${t.token}`, ...(cid ? { cookies: { cid } } : {}) });
const phone = async () => cookieOf(await menu(), "cid");
const both = () => [{ item_id: beer, qty: 2 }, { item_id: S.itemId, qty: 1, note: "less chilli" }, { item_id: momo, qty: 3 }];
const send = (cid: string, o: object = {}) => app.inject({ method: "POST", url: `/m/${S.slug}/t/${table.token}/orders`, cookies: { cid }, payload: { client_ref: randomUUID(), items: both(), food_later: true, ...o } });
const byPublic = (publicId: string) => ownerDb.order.findUniqueOrThrow({ where: { public_id: publicId }, include: { items: true, food_order: { include: { items: true } }, events: true } });
const placed = async (o: object = {}, cid?: string) => { const r = await send(cid ?? (await phone()), o); assert.equal(r.statusCode, 201, r.body); return byPublic(r.json().public_id); };
const ask = (publicId: string) => app.inject({ method: "POST", url: `/order/${publicId}/food`, headers: { "content-type": "application/x-www-form-urlencoded", origin: "null" }, payload: "" });
const move = (id: string, from: string, to: string, reason?: string) => call("POST", `/staff/orders/${id}/transition`, worker, { action_id: randomUUID(), from, to, reason });
const board = async () => (await call("GET", "/staff/snapshot", worker)).json();
const onBoard = async (id: string) => (await board()).orders.find((o: { id: string }) => o.id === id);
const page = async (publicId: string) => (await app.inject({ method: "GET", url: `/order/${publicId}` })).body;
const split = (id: string) => call("POST", `/staff/orders/${id}/drinks-first`, worker, {});

before(async () => {
  app = await buildServer();
  await app.ready();
  S = await createShop("2580");
  N = await createShop("9753");
  beer = await addItem(S.shopId, "Druk Lager", "90.00", { category: "Beers" });
  momo = await addItem(S.shopId, "Pork Momo", "150.00", { category: "Momo" });
  for (const f of [S, N]) await ownerDb.invoiceCounter.create({ data: { shop_id: f.shopId } });
  const login = async (f: Fixture) => (await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: f.ownerEmail, password: f.ownerPassword } })).json().access_token as string;
  owner = await login(S);
  nOwner = await login(N);
  assert.equal((await call("PATCH", "/owner/shop", owner, { drinks_first: true })).json().shop.drinks_first, true);
  const dv = cookieOf(await call("POST", "/auth/devices", owner, { label: "Counter" } as object), "dv");
  worker = (await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: S.pin } })).json().access_token;
});
beforeEach(async () => { table = await addTable(S.shopId, `T${++tn}`); });
after(async () => {
  await dropShop(S.shopId);
  await dropShop(N.shopId);
  await app.close();
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("drinks first: the guest chooses", () => {
  it("makes two orders on one bill, drinks at once and food on hold", async () => {
    const d = await placed();
    const f = d.food_order!;
    assert.deepEqual(d.items.map((i) => i.name_snapshot), ["Druk Lager"]);
    assert.equal(f.items.length, 2);
    assert.equal(f.items.find((i) => i.note)!.note, "less chilli");
    assert.equal(f.session_id, d.session_id);
    assert.equal(f.customer_id, d.customer_id);
    assert.notEqual(f.short_code, d.short_code);
    assert.ok(f.food_held_at && !f.food_asked_at);
    const b = await board();
    const [bd, bf] = [d.id, f.id].map((id) => b.orders.find((o: { id: string }) => o.id === id));
    assert.equal(bf.held, true);
    assert.equal(bf.drinks_out_at, null);
    assert.equal(bd.held, undefined);
    assert.equal(bd.food_waits, f.short_code);
    const bill = b.sessions.find((s: { id: string }) => s.id === d.session_id);
    assert.equal(bill.food_later, 1);
    assert.equal(bill.total_so_far, "810.00"); // 2x90 + 180 + 3x150, the same as in one order
  });

  it("is never split without the choice, without both kinds, or where the shop has it off", async () => {
    const cid = await phone();
    assert.equal((await placed({ food_later: undefined }, cid)).food_order, null);
    assert.equal((await placed({ items: [{ item_id: beer, qty: 1 }] }, cid)).food_order, null);
    assert.equal((await placed({ items: [{ item_id: momo, qty: 1 }] }, cid)).food_order, null);
    await call("PATCH", "/owner/shop", owner, { drinks_first: false });
    const o = await placed({}, cid).finally(() => call("PATCH", "/owner/shop", owner, { drinks_first: true }));
    assert.equal(o.food_order, null);
    assert.equal(o.items.length, 3);
  });

  it("a cart sent twice makes nothing new, and the answer lists every dish", async () => {
    const cid = await phone(), ref = { client_ref: randomUUID() };
    const [a, b] = await Promise.all([send(cid, ref), send(cid, ref)]);
    assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 201]);
    assert.equal(a.json().public_id, b.json().public_id);
    for (const r of [a, b]) assert.deepEqual(r.json().items.map((i: { qty: number }) => i.qty).sort(), [1, 2, 3]);
    assert.equal(await ownerDb.order.count({ where: { table_id: table.id } }), 2);
  });

  it("counted stock is taken once", async () => {
    await ownerDb.menuItem.update({ where: { id: momo }, data: { stock_count: 5 } });
    await placed();
    assert.equal((await ownerDb.menuItem.findUniqueOrThrow({ where: { id: momo } })).stock_count, 2);
    assert.equal((await send(await phone(), { party: "new" })).statusCode, 409); // 3 more than are left
    await ownerDb.menuItem.update({ where: { id: momo }, data: { stock_count: null, available: true } });
  });
});

describe("drinks first: starting the food", () => {
  it("the guest asks: the kitchen gets a new ticket, timed from now", async () => {
    const d = await placed(), f = d.food_order!;
    await ownerDb.order.update({ where: { id: f.id }, data: { created_at: new Date(Date.now() - 40 * 60_000) } });
    const r = await ask(f.public_id);
    assert.equal(r.statusCode, 303);
    assert.equal(r.headers.location, `/order/${f.public_id}`);
    const t = await onBoard(f.id);
    assert.equal(t.held, undefined);
    assert.equal(t.status, "pending");
    assert.ok(Date.now() - Date.parse(t.created_at) < 60_000);
    const first = (await byPublic(f.public_id)).food_asked_at;
    await ask(f.public_id); // tapped again
    assert.deepEqual((await byPublic(f.public_id)).food_asked_at, first);
  });

  it("staff start it: straight to cooking, and the guest's tap afterwards changes nothing", async () => {
    const d = await placed(), f = d.food_order!;
    await move(d.id, "pending", "preparing");
    await move(d.id, "preparing", "served");
    assert.ok((await onBoard(f.id)).drinks_out_at);
    assert.equal((await move(f.id, "pending", "preparing")).statusCode, 200);
    assert.equal((await ask(f.public_id)).statusCode, 303);
    const o = await byPublic(f.public_id);
    assert.equal(o.status, "preparing");
    assert.ok(o.food_asked_at);
  });

  it("the bill waits for the food, then takes one payment for everything", async () => {
    const d = await placed(), f = d.food_order!;
    await move(d.id, "pending", "preparing");
    await move(d.id, "preparing", "served");
    const close = () => call("POST", `/staff/sessions/${d.session_id}/close`, worker, { payment_method: "cash" });
    assert.equal(code(await close()), "ORDERS_IN_PROGRESS");
    await move(f.id, "pending", "preparing");
    await move(f.id, "preparing", "served");
    const r = await close();
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().document.total, "810.00");
  });

  it("food nobody wants any more is cancelled and not charged", async () => {
    const d = await placed(), f = d.food_order!;
    assert.equal((await app.inject({ method: "POST", url: `/order/${f.public_id}/cancel`, payload: {} })).statusCode, 200);
    await ask(f.public_id);
    assert.equal((await byPublic(f.public_id)).status, "cancelled");
    assert.equal((await board()).sessions.find((s: { id: string }) => s.id === d.session_id).total_so_far, "180.00");
    assert.equal((await onBoard(d.id)).food_waits, undefined);
  });
});

describe("drinks first: what the guest sees", () => {
  it("the button is on both order pages and on this phone's menu, and only there", async () => {
    const cid = await phone(), d = await placed({}, cid), f = d.food_order!;
    const button = `action="/order/${f.public_id}/food"`;
    for (const p of [d.public_id, f.public_id]) assert.ok((await page(p)).includes(button));
    assert.ok((await menu(cid)).body.includes(button));
    assert.ok(!(await menu()).body.includes(f.public_id)); // a friend's phone gets no link to this order
    await ask(f.public_id);
    for (const p of [d.public_id, f.public_id]) assert.ok(!(await page(p)).includes(button));
    assert.ok((await page(d.public_id)).includes(`Your food is order #${f.short_code}`));
    assert.ok(!(await menu(cid)).body.includes(button));
  });

  it("marks every size of a drink as a drink, also when sizes share one card", async () => {
    const ids = await Promise.all(["Can", "Bottle"].map((z) => addItem(S.shopId, `Zeta Beer (${z})`, "110.00", { category: "Beers" })));
    const { body } = await menu();
    for (const id of ids) assert.match(body, new RegExp(`data-id="${id}"[^>]* data-k="d"`));
    assert.match(body, new RegExp(`data-id="${momo}"[^>]* data-k="f"`));
  });

  it("the menu offers the choice only where it is on", async () => {
    assert.match((await menu()).body, /<fieldset id="when"/);
    for (const css of [/#when\{/, /\.food\{/]) assert.match((await menu()).body, css); // and it is styled
    const nt = await addTable(N.shopId, "N1");
    await addItem(N.shopId, "Coke", "60.00", { category: "Drinks" });
    assert.doesNotMatch((await menu(undefined, nt, N.slug)).body, /<fieldset id="when"|data-k=/);
  });
});

describe("drinks first: staff do it for a guest who says so", () => {
  it("takes the food off a new order, prices and notes unchanged, once", async () => {
    const cid = await phone(), d = await placed({ food_later: undefined }, cid);
    const before = d.items.map((i) => [i.id, i.line_total.toFixed(2), i.note]).sort();
    const r = await split(d.id);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await split(d.id)).json().food_order_id, r.json().food_order_id);
    const now = await byPublic(d.public_id);
    assert.deepEqual([...now.items, ...now.food_order!.items].map((i) => [i.id, i.line_total.toFixed(2), i.note]).sort(), before);
    assert.equal((await onBoard(r.json().food_order_id)).held, true);
    // The guest's phone never got the first answer and sends the cart again: every dish is still counted.
    const again = await send(cid, { client_ref: d.client_ref, food_later: undefined });
    assert.equal(again.json().items.length, 3);
  });

  it("is refused once the kitchen accepted, for one kind only, and where it is off", async () => {
    const d = await placed({ food_later: undefined });
    await move(d.id, "pending", "preparing");
    assert.equal(code(await split(d.id)), "ALREADY_ACCEPTED");
    table = await addTable(S.shopId, `T${++tn}`);
    assert.equal(code(await split((await placed({ items: [{ item_id: beer, qty: 1 }] })).id)), "NOT_BOTH");
    table = await addTable(S.shopId, `T${++tn}`);
    const e = await placed({ food_later: undefined });
    await call("PATCH", "/owner/shop", owner, { drinks_first: false });
    assert.equal(code(await split(e.id)), "DRINKS_FIRST_OFF");
    await call("PATCH", "/owner/shop", owner, { drinks_first: true });
    assert.equal((await call("POST", `/staff/orders/${e.id}/drinks-first`, nOwner, {})).statusCode, 404); // another restaurant
  });
});

it("knows drinks sections by name, and food that only sounds like them", () => {
  for (const c of ["Drinks", "Beers", "Whiskey", "Cognac", "Soju", "Hot Coffee", "Cold Beverages", "Smoothies", "Wine", "Cocktails", "Tea"]) assert.equal(isDrinkSection(c), true, c);
  for (const c of ["Bar Snacks", "Mains", "Snacks and Sides", "Combos", "Ramen", "Starters", "Barbecue"]) assert.equal(isDrinkSection(c), false, c);
});

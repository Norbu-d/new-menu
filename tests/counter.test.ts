import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { prisma } from "../src/db/client.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { buildServer } from "../src/server.js";
import { addItem, addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
let S: Fixture;
let other: Fixture;
let owner: string;
let otherOwner: string;
let worker: string;
let table: { id: string; token: string };
let t2: { token: string };
let cid: string;
let coke: string;
let momo: string;

const cookieOf = (r: LightMyRequestResponse, n: string) => (r.cookies as { name: string; value: string }[]).find((c) => c.name === n)!.value;
const call = (method: "GET" | "POST" | "PUT" | "PATCH", url: string, token: string, payload?: object) => app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
const stock = async (id = coke) => { const m = await ownerDb.menuItem.findUniqueOrThrow({ where: { id } }); return [m.stock_count, m.available]; };
const setStock = (body: object, id = coke, token = owner) => call("PUT", `/owner/menu/${id}/stock`, token, body);
const order = (items: { item_id: string; qty: number; note?: string }[], ref = randomUUID(), token = table.token) => app.inject({ method: "POST", url: `/m/${S.slug}/t/${token}/orders`, cookies: { cid }, payload: { client_ref: ref, items } });
const idOf = async (r: LightMyRequestResponse) => (await ownerDb.order.findUniqueOrThrow({ where: { public_id: r.json().public_id }, include: { items: true } }));
const move = (id: string, from: string, to: string, token = worker) => call("POST", `/staff/orders/${id}/transition`, token, { action_id: randomUUID(), from, to, ...(to === "cancelled" ? { reason: "test cancel" } : {}) });
const sell = (items: { item_id: string; qty: number }[], total: string, extra: object = {}) => call("POST", "/staff/counter-sales", worker, { client_ref: randomUUID(), items, expected_total: total, payment_method: "cash", ...extra });

before(async () => {
  app = await buildServer();
  await app.ready();
  S = await createShop("2580");
  other = await createShop("9753");
  table = await addTable(S.shopId, "T1");
  t2 = await addTable(S.shopId, "Counter"); // an owner's own table with the name the hidden one would like
  await ownerDb.shop.update({ where: { id: S.shopId }, data: { gst_registered: true, tin: "TEST000001", service_charge_rate: "10" } });
  await ownerDb.invoiceCounter.create({ data: { shop_id: S.shopId } });
  coke = await addItem(S.shopId, "Coke", "60.00", { category: "Drinks" });
  momo = await addItem(S.shopId, "Momo", "120.00");
  const login = async (f: Fixture) => (await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: f.ownerEmail, password: f.ownerPassword } })).json().access_token as string;
  owner = await login(S);
  otherOwner = await login(other);
  const dv = cookieOf(await call("POST", "/auth/devices", owner, { label: "Counter" }), "dv");
  worker = (await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: S.pin } })).json().access_token;
  cid = cookieOf(await app.inject({ method: "GET", url: `/m/${S.slug}/t/${table.token}` }), "cid");
});
beforeEach(() => resetRateLimits());
after(async () => {
  await dropShop(S.shopId);
  await dropShop(other.shopId);
  await app.close();
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("stock counts", () => {
  it("an item nobody counts is never touched", async () => {
    assert.equal((await order([{ item_id: coke, qty: 3 }])).statusCode, 201);
    assert.deepEqual(await stock(), [null, true]);
  });

  it("the owner sets, adds and stops, each change logged with who; staff and other shops cannot", async () => {
    assert.equal((await setStock({ set: 5 })).statusCode, 200);
    assert.equal((await setStock({ add: 24 })).json().item.stock_count, 29);
    assert.equal((await setStock({ set: null })).json().item.stock_count, null);
    assert.equal((await setStock({ set: 10 })).statusCode, 200);
    const log = (await call("GET", `/owner/menu/${coke}/stock`, owner)).json().changes;
    assert.deepEqual(log.map((c: { from: number; to: number; by: string }) => [c.from, c.to, c.by]), [[null, 10, "Owner"], [29, null, "Owner"], [5, 29, "Owner"], [null, 5, "Owner"]]);
    for (const bad of [{ set: -1 }, { set: 1.5 }, { add: 0 }, {}, { set: 1, add: 1 }]) assert.equal((await setStock(bad)).statusCode, 400, JSON.stringify(bad));
    assert.equal((await setStock({ set: 1 }, coke, worker)).statusCode, 403);
    assert.equal((await setStock({ set: 1 }, coke, otherOwner)).statusCode, 404);
    assert.equal((await call("GET", `/owner/menu/${coke}/stock`, otherOwner)).json().changes.length, 0);
    assert.deepEqual(await stock(), [10, true]);
  });

  it("an order lowers it once, however often it is sent", async () => {
    await setStock({ set: 10 });
    const ref = randomUUID();
    const items = [{ item_id: coke, qty: 2 }, { item_id: coke, qty: 1, note: "cold" }];
    assert.equal((await order(items, ref)).statusCode, 201);
    assert.equal((await order(items, ref)).statusCode, 200);
    assert.deepEqual(await stock(), [7, true]);
  });

  it("sold out at zero; too many is refused whole, with nothing taken", async () => {
    await setStock({ set: 2 });
    const no = await order([{ item_id: momo, qty: 1 }, { item_id: coke, qty: 3 }]);
    assert.equal(no.statusCode, 409);
    assert.match(no.json().error.message, /Only 2 left: Coke/);
    assert.deepEqual(await stock(), [2, true]);
    assert.equal((await order([{ item_id: coke, qty: 2 }])).statusCode, 201);
    assert.deepEqual(await stock(), [0, false]);
    assert.match((await order([{ item_id: coke, qty: 1 }])).json().error.message, /Sold out/);
    assert.equal((await call("POST", `/staff/menu/${coke}/availability`, worker, { available: true })).json().error.code, "NONE_LEFT");
    assert.equal((await call("PATCH", `/owner/menu/${coke}`, owner, { available: true })).json().error.code, "NONE_LEFT");
    await setStock({ add: 6 });
    assert.deepEqual(await stock(), [6, true]);
  });

  it("many guests after the last ones: exactly that many get them", async () => {
    await setStock({ set: 3 });
    const all = await Promise.all(Array.from({ length: 8 }, (_, i) => order([{ item_id: coke, qty: 1 }], randomUUID(), i % 2 ? table.token : t2.token)));
    assert.deepEqual([201, 409].map((c) => all.filter((r) => r.statusCode === c).length), [3, 5], all.map((r) => r.body).join("\n"));
    assert.deepEqual(await stock(), [0, false]);
  });

  it("every way of taking an order back returns it, once", async () => {
    await setStock({ set: 10 });
    // the guest cancels
    const a = await order([{ item_id: coke, qty: 2 }]);
    for (let i = 0; i < 2; i++) await app.inject({ method: "POST", url: `/order/${a.json().public_id}/cancel`, payload: {} });
    assert.deepEqual(await stock(), [10, true]);
    // staff cancel, sent twice
    const b = await idOf(await order([{ item_id: coke, qty: 10 }]));
    assert.deepEqual(await stock(), [0, false]);
    const body = { action_id: randomUUID(), from: "pending", to: "cancelled", reason: "test cancel" };
    for (let i = 0; i < 2; i++) assert.equal((await call("POST", `/staff/orders/${b.id}/transition`, worker, body)).statusCode, 200);
    assert.deepEqual(await stock(), [10, true], "and it is on sale again");
    // one taken off, then the rest cancelled
    const c = await idOf(await order([{ item_id: coke, qty: 4 }, { item_id: momo, qty: 1 }]));
    const line = c.items.find((i) => i.item_id === coke)!;
    const off = { action_id: randomUUID(), qty: 1, reason: "changed mind" };
    for (let i = 0; i < 2; i++) assert.equal((await call("POST", `/staff/orders/${c.id}/lines/${line.id}/remove`, worker, off)).statusCode, 200);
    assert.deepEqual(await stock(), [7, true]);
    await move(c.id, "pending", "cancelled");
    assert.deepEqual(await stock(), [10, true]);
  });

  it("an order from before counting started gives nothing back, and a hand-made sold-out stays", async () => {
    await setStock({ set: null });
    const o = await idOf(await order([{ item_id: coke, qty: 2 }]));
    await setStock({ set: 5 });
    await move(o.id, "pending", "cancelled");
    assert.deepEqual(await stock(), [5, true]);
    const p = await idOf(await order([{ item_id: coke, qty: 1 }]));
    await call("POST", `/staff/menu/${coke}/availability`, worker, { available: false });
    await move(p.id, "pending", "cancelled");
    assert.deepEqual(await stock(), [5, false]);
    await call("POST", `/staff/menu/${coke}/availability`, worker, { available: true });
  });
});

describe("counter sale", () => {
  // Coke 60 incl. 5% GST: net 57.14 + 10% service 5.71 + GST on both, rounded to the ngultrum.
  let total: string;

  it("quotes the same total the bill will have, and saves nothing", async () => {
    const before = await ownerDb.order.count({ where: { shop_id: S.shopId } });
    const q = await call("POST", "/staff/counter-sales/quote", worker, { items: [{ item_id: coke, qty: 2 }] });
    assert.equal(q.statusCode, 200, q.body);
    total = q.json().total;
    assert.equal(total, "132.00");
    assert.equal(await ownerDb.order.count({ where: { shop_id: S.shopId } }), before);
  });

  it("issues a normal bill at once: next serial, stock lowered, a retry returns the same bill", async () => {
    await setStock({ set: 10 });
    const ref = randomUUID();
    const r = await sell([{ item_id: coke, qty: 2 }], total, { client_ref: ref, payment_method: "online", payment_app: "mbob" });
    assert.equal(r.statusCode, 201, r.body);
    const doc = r.json().document;
    assert.deepEqual([doc.kind, doc.total, doc.table, doc.payment_app], ["tax_invoice", total, "Counter sale", "mbob"]);
    const again = await sell([{ item_id: coke, qty: 2 }], total, { client_ref: ref, payment_method: "online", payment_app: "mbob" });
    assert.equal(again.statusCode, 200);
    assert.deepEqual(again.json().document, JSON.parse(JSON.stringify(doc)));
    assert.deepEqual(await stock(), [8, true]);
    assert.equal((await call("GET", `/staff/sessions/${r.json().session_id}/bill.pdf`, worker)).statusCode, 200);
  });

  it("refuses a changed total, a sold-out item and a stranger, leaving nothing behind", async () => {
    const n = await ownerDb.tableSession.count({ where: { shop_id: S.shopId } });
    const next = (await ownerDb.invoiceCounter.findUniqueOrThrow({ where: { shop_id: S.shopId } })).next_serial;
    assert.equal((await sell([{ item_id: coke, qty: 2 }], "120.00")).json().error.code, "PRICE_CHANGED");
    assert.equal((await sell([{ item_id: coke, qty: 9 }], "594.00")).json().error.code, "ITEM_UNAVAILABLE");
    assert.equal((await call("POST", "/staff/counter-sales", otherOwner, { client_ref: randomUUID(), items: [{ item_id: coke, qty: 2 }], expected_total: total, payment_method: "cash" })).statusCode, 409);
    assert.equal((await app.inject({ method: "POST", url: "/staff/counter-sales", payload: {} })).statusCode, 401);
    assert.equal(await ownerDb.tableSession.count({ where: { shop_id: S.shopId } }), n);
    assert.equal((await ownerDb.invoiceCounter.findUniqueOrThrow({ where: { shop_id: S.shopId } })).next_serial, next);
    assert.deepEqual(await stock(), [8, true]);
  });

  it("serials stay gapless when counter sales, table bills and refusals run at once", async () => {
    const o = await idOf(await order([{ item_id: momo, qty: 1 }]));
    for (const w of await ownerDb.order.findMany({ where: { shop_id: S.shopId, table_id: table.id, status: "pending", id: { not: o.id } } })) await move(w.id, "pending", "cancelled");
    await move(o.id, "pending", "preparing");
    await move(o.id, "preparing", "served");
    await setStock({ set: 6 }); // after the cancels above, which put stock back
    const all = await Promise.all([
      ...Array.from({ length: 6 }, () => sell([{ item_id: coke, qty: 2 }], total)),
      call("POST", `/staff/sessions/${o.session_id}/close`, worker, { payment_method: "cash" }),
    ]);
    assert.equal(all.filter((r) => r.statusCode === 201).length, 3, all.map((r) => r.body.slice(0, 200)).join("\n"));
    assert.equal(all[6]!.statusCode, 200, all[6]!.body);
    assert.deepEqual(await stock(), [0, false]);
    const serials = (await ownerDb.tableSession.findMany({ where: { shop_id: S.shopId, invoice_serial: { not: null } }, orderBy: { invoice_serial: "asc" } })).map((s) => s.invoice_serial);
    assert.deepEqual(serials, serials.map((_, i) => i + 1));
    assert.equal(serials.length, 5);
  });

  it("counts in the day's variance and shows apart in Today and Revenue", async () => {
    const d = (await call("GET", "/owner/reconcile", owner)).json();
    assert.deepEqual(d.counter_sales, { bills: 4, total: "528.00" });
    assert.equal(d.billed.total, "660.00"); // 4 x 132 at the counter + the table's 132
    assert.equal(d.billed.online, "132.00");
    await call("PUT", `/owner/reconcile/${d.date}`, owner, { cash_declared: 396, bank_credited: 132 });
    assert.equal((await call("GET", "/owner/reconcile", owner)).json().variance, "-132.00", "a counter sale kept out of the drawer shows as missing");
    const r = (await call("GET", "/owner/dashboard", owner)).json();
    assert.deepEqual(r.counter_sales, { sales: 4, value: "480.00" });
    assert.equal(r.cancellations.after_accept, 0);
  });

  it("the hidden table is never listed, printed, renamed, scanned or ordered on", async () => {
    const hidden = await ownerDb.table.findFirstOrThrow({ where: { shop_id: S.shopId, is_counter: true } });
    assert.equal(await ownerDb.table.count({ where: { shop_id: S.shopId, is_counter: true } }), 1);
    const list = (await call("GET", "/owner/tables", owner)).json().tables.map((t: { label: string }) => t.label);
    assert.deepEqual(list, ["Counter", "T1"]);
    assert.ok(!(await call("GET", "/owner/tables/qr-sheet", owner)).body.includes(hidden.token));
    assert.equal((await call("PATCH", `/owner/tables/${hidden.id}`, owner, { active: true })).statusCode, 404);
    assert.equal((await call("POST", `/owner/tables/${hidden.id}/regenerate`, owner)).statusCode, 404);
    assert.equal((await call("GET", `/owner/tables/${hidden.id}/qr.svg`, owner)).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: `/q/${hidden.token}` })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: `/m/${S.slug}/t/${hidden.token}` })).statusCode, 404);
    assert.equal((await order([{ item_id: momo, qty: 1 }], randomUUID(), hidden.token)).statusCode, 404);
    const snap = (await call("GET", "/staff/snapshot", worker)).json();
    for (const list of [snap.sessions, snap.orders]) assert.equal(list.some((s: { table: string }) => s.table === hidden.label), false, "not on the kitchen board or in Bills");
  });

  it("the owner can refund one with a credit note", async () => {
    const s = await ownerDb.tableSession.findFirstOrThrow({ where: { shop_id: S.shopId, table: { is_counter: true } } });
    assert.equal((await call("POST", `/owner/sessions/${s.id}/credit-note`, owner, { reason: "wrong drink" })).statusCode, 201);
  });
});

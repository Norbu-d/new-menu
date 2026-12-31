import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildServer } from "../src/server.js";
import { prisma } from "../src/db/client.js";
import { subscribe, type ShopEvent } from "../src/events/bus.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { addItem, addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
let S: Fixture;
let B: Fixture;
let table: { id: string; token: string; label: string };
let momo: string;
let soldOut: string;
let gone: string;
let cid: string;

const menuUrl = (f: Fixture, token: string) => `/m/${f.slug}/t/${token}`;
const cookieOf = (res: LightMyRequestResponse, name: string) =>
  (res.cookies as { name: string; value: string }[]).find((c) => c.name === name)?.value;

function order(items: { item_id: string; qty: number; note?: string }[], ref = randomUUID(), opts: { token?: string; f?: Fixture; cookie?: string | null } = {}) {
  const c = opts.cookie === undefined ? cid : opts.cookie;
  return app.inject({
    method: "POST",
    url: `${menuUrl(opts.f ?? S, opts.token ?? table.token)}/orders`,
    cookies: c ? { cid: c } : {},
    payload: { client_ref: ref, items },
  });
}

before(async () => {
  S = await createShop();
  B = await createShop();
  await ownerDb.shop.update({ where: { id: S.shopId }, data: { gst_registered: true, prices_include_gst: true } });
  table = await addTable(S.shopId, "T1");
  momo = await addItem(S.shopId, "Veg Momo", "120.00", { category: "Momo" });
  soldOut = await addItem(S.shopId, "Jasha Maru", "250.00", { available: false });
  gone = await addItem(S.shopId, "Old Dish", "99.00", { deleted_at: new Date() });
  app = await buildServer();
  await app.ready();
  const res = await app.inject({ method: "GET", url: menuUrl(S, table.token) });
  cid = cookieOf(res, "cid")!;
});
beforeEach(() => resetRateLimits());
after(async () => {
  await app.close();
  await dropShop(S.shopId);
  await dropShop(B.shopId);
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("menu page", () => {
  it("renders the menu with safe headers, sets the customer cookie, and opens no session", async () => {
    const res = await app.inject({ method: "GET", url: menuUrl(S, table.token) });
    assert.equal(res.statusCode, 200);
    assert.match(res.headers["content-type"] as string, /text\/html/);
    assert.equal(res.headers["referrer-policy"], "no-referrer");
    assert.match(res.headers["content-security-policy"] as string, /script-src 'nonce-/);
    assert.ok(cookieOf(res, "cid"), "customer cookie set");
    assert.match(res.body, /Veg Momo/);
    assert.match(res.body, /Prices include 5% GST/);
    assert.match(res.body, /Sold out/);
    assert.doesNotMatch(res.body, /Old Dish/, "deleted items are not shown");
    assert.equal(await ownerDb.tableSession.count({ where: { shop_id: S.shopId } }), 0);
  });

  it("lets a guest open dish photos, and only sends that script when the menu has a photo", async () => {
    const P = await createShop();
    const pt = await addTable(P.shopId, "T1");
    const page = async () => (await app.inject({ method: "GET", url: menuUrl(P, pt.token) })).body;
    await ownerDb.menuItem.update({ where: { id: P.itemId }, data: { name: "Zzz Unknown Dish" } }); // no photo matches it
    assert.doesNotMatch(await page(), /Open photo of/, "a menu of plain tiles has no photo viewer");
    await addItem(P.shopId, "Cheese Momo", "120.00"); // has a bundled stock photo
    const body = await page();
    assert.equal((body.match(/class="tile ph"/g) ?? []).length, 1);
    assert.match(body, /<script nonce="[^"]+">\(function\(\)\{\nvar tiles=[\s\S]*?Open photo of/);
    assert.match(body, /\.pv\{position:fixed/);
    await dropShop(P.shopId);
  });

  it("404s an unknown token, a wrong shop's token and a malformed path", async () => {
    for (const url of [menuUrl(S, "x".repeat(22)), menuUrl(B, table.token), "/m/BAD!/t/abc"]) {
      assert.equal((await app.inject({ method: "GET", url })).statusCode, 404, url);
    }
  });

  it("escapes item names (no stored XSS)", async () => {
    const id = await addItem(S.shopId, `<img src=x onerror=alert(1)>`, "10.00", { category: "Zz" });
    const res = await app.inject({ method: "GET", url: menuUrl(S, table.token) });
    assert.doesNotMatch(res.body, /<img src=x/);
    assert.match(res.body, /&lt;img src=x/);
    await ownerDb.menuItem.delete({ where: { id } });
  });

  it("stays under the 100 KB gzipped budget with a large 120-item menu", async () => {
    const t = await addTable(S.shopId, "BIG");
    const big = await createShop();
    const bt = await addTable(big.shopId, "T1");
    await ownerDb.menuItem.createMany({
      data: Array.from({ length: 120 }, (_, i) => ({
        shop_id: big.shopId,
        name: `Dish number ${i} with a fairly long descriptive name`,
        name_dzongkha: "ཟས་",
        price: `${100 + i}.00`,
        category: `Category ${i % 8}`,
      })),
    });
    const res = await app.inject({ method: "GET", url: menuUrl(big, bt.token) });
    const gz = gzipSync(res.body).length;
    assert.ok(gz < 100 * 1024, `menu page is ${gz} bytes gzipped`);
    // Every section is a page of the book, and the page-turn script comes with it under the nonce.
    const book = /<div class="book" id="book">([\s\S]*?)<\/div><p id="pg-live"/.exec(res.body);
    assert.ok(book, "sections are wrapped in the book");
    const pages = (book![1].match(/<section class="cat"/g) ?? []).length;
    assert.ok(pages >= 8, `${pages} pages`);
    assert.equal((res.body.match(/<a class="tab/g) ?? []).length, pages, "one chip per page");
    assert.match(res.body, /<script nonce="[^"]+">\(function\(\)\{\nvar book=document\.getElementById\('book'\)/);
    await ownerDb.table.delete({ where: { id: t.id } });
    await dropShop(big.shopId);
  });
});

describe("placing orders", () => {
  let first: { public_id: string; short_code: string };
  const ref = randomUUID();

  it("refuses an order without the customer cookie", async () => {
    const res = await order([{ item_id: S.itemId, qty: 1 }], randomUUID(), { cookie: null });
    assert.equal(res.statusCode, 400);
  });

  it("creates an order with price + GST snapshots, opens a session, appends an event, publishes", async () => {
    const seen: ShopEvent[] = [];
    const off = subscribe(S.shopId, (e) => seen.push(e));
    const res = await order([{ item_id: S.itemId, qty: 2, note: "less chilli" }, { item_id: momo, qty: 1 }], ref);
    off();
    assert.equal(res.statusCode, 201, res.body);
    first = res.json();
    assert.match(first.short_code, /^A\d+$/);

    const o = await ownerDb.order.findUnique({ where: { public_id: first.public_id }, include: { items: true, events: true } });
    assert.ok(o);
    const ema = o.items.find((i) => i.item_id === S.itemId)!;
    assert.equal(ema.price_snapshot.toFixed(2), "180.00");
    assert.equal(ema.gst_rate_snapshot.toFixed(2), "5.00");
    assert.equal(ema.gst_amount.toFixed(2), "17.14"); // 360 x 5/105, per line, half-up
    assert.equal(ema.note, "less chilli");
    assert.deepEqual(o.events.map((e) => [e.from_status, e.to_status]), [[null, "pending"]]);
    assert.equal(await ownerDb.tableSession.count({ where: { shop_id: S.shopId, status: "open" } }), 1);
    assert.equal(seen[0]?.type, "order.created");
  });

  it("a retried POST with the same client_ref returns the same order and creates nothing", async () => {
    const res = await order([{ item_id: S.itemId, qty: 2 }], ref);
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().public_id, first.public_id);
    assert.equal(await ownerDb.order.count({ where: { shop_id: S.shopId } }), 1);
  });

  it("a retry says what the saved order holds, so the page can send dishes added since as a new order", async () => {
    const res = await order([{ item_id: S.itemId, qty: 2 }, { item_id: momo, qty: 3 }], ref);
    assert.equal(res.statusCode, 200);
    const held = Object.fromEntries((res.json().items as { item_id: string; qty: number }[]).map((i) => [i.item_id, i.qty]));
    assert.deepEqual(held, { [S.itemId]: 2, [momo]: 1 });
  });

  it("a second order joins the same open session with the next short code", async () => {
    const res = await order([{ item_id: momo, qty: 3 }]);
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().short_code, "A2");
    const sessions = await ownerDb.tableSession.findMany({ where: { shop_id: S.shopId } });
    assert.equal(sessions.length, 1);
  });

  it("menu price changes never alter past orders", async () => {
    await ownerDb.menuItem.update({ where: { id: S.itemId }, data: { price: "999.00" } });
    const o = await ownerDb.order.findUnique({ where: { public_id: first.public_id }, include: { items: true } });
    assert.equal(o!.items.find((i) => i.item_id === S.itemId)!.price_snapshot.toFixed(2), "180.00");
    await ownerDb.menuItem.update({ where: { id: S.itemId }, data: { price: "180.00" } });
  });

  it("rejects sold-out, deleted and other-shop items server-side", async () => {
    const r1 = await order([{ item_id: soldOut, qty: 1 }]);
    assert.equal(r1.statusCode, 409);
    assert.equal(r1.json().error.code, "ITEM_UNAVAILABLE");
    assert.equal((await order([{ item_id: gone, qty: 1 }])).statusCode, 409);
    const r3 = await order([{ item_id: B.itemId, qty: 1 }]);
    assert.equal(r3.statusCode, 409);
    assert.equal(r3.json().error.code, "ITEM_NOT_FOUND");
  });

  it("rejects invalid bodies", async () => {
    assert.equal((await order([])).statusCode, 400);
    assert.equal((await order([{ item_id: momo, qty: 0 }])).statusCode, 400);
    assert.equal((await order([{ item_id: momo, qty: 51 }])).statusCode, 400);
  });

  it("rate limits per table + device", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 10; i++) codes.push((await order([{ item_id: momo, qty: 1 }])).statusCode);
    assert.ok(codes.slice(0, 8).every((c) => c === 201), String(codes));
    assert.equal(codes[9], 429);
  });

  it("refuses orders when the shop is suspended", async () => {
    await ownerDb.shop.update({ where: { id: S.shopId }, data: { status: "suspended" } });
    const res = await order([{ item_id: momo, qty: 1 }]);
    await ownerDb.shop.update({ where: { id: S.shopId }, data: { status: "active" } });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error.code, "SHOP_SUSPENDED");
  });

  it("simultaneous first orders on a fresh table share ONE session and get unique codes", async () => {
    const t2 = await addTable(S.shopId, "T2");
    const results = await Promise.all(Array.from({ length: 6 }, () => order([{ item_id: momo, qty: 1 }], randomUUID(), { token: t2.token })));
    assert.ok(results.every((r) => r.statusCode === 201), results.map((r) => r.statusCode).join(","));
    const codes = results.map((r) => r.json().short_code);
    assert.equal(new Set(codes).size, codes.length);
    assert.equal(await ownerDb.tableSession.count({ where: { table_id: t2.id } }), 1);
  });
});

describe("customer status page + running total", () => {
  it("shows the order status and the table's total so far, excluding cancelled orders", async () => {
    const t3 = await addTable(S.shopId, "T3");
    const a = (await order([{ item_id: S.itemId, qty: 1 }], randomUUID(), { token: t3.token })).json();
    const b = (await order([{ item_id: momo, qty: 2 }], randomUUID(), { token: t3.token })).json();

    let s = (await app.inject({ method: "GET", url: `/order/${a.public_id}/status.json` })).json();
    assert.equal(s.status, "pending");
    assert.equal(s.bill.total, "420.00"); // 180 + 2 x 120, GST included
    assert.equal(s.bill.orders.length, 2);

    await ownerDb.order.update({ where: { public_id: b.public_id }, data: { status: "cancelled" } });
    s = (await app.inject({ method: "GET", url: `/order/${a.public_id}/status.json` })).json();
    assert.equal(s.bill.total, "180.00");

    const html = await app.inject({ method: "GET", url: `/order/${a.public_id}` });
    assert.equal(html.statusCode, 200);
    assert.match(html.body, new RegExp(`Order #${a.short_code}`));
    assert.match(html.body, /Total so far/);
    assert.match(html.body, /http-equiv="refresh"/);

    const menu = await app.inject({ method: "GET", url: menuUrl(S, t3.token) });
    assert.match(menu.body, /Your table's bill so far/, "running total is on the menu page itself, not behind a tap");
    const line = /<summary class="bh">([\s\S]*?)<\/summary>/.exec(menu.body)![1]!;
    assert.match(line, new RegExp(`#${a.short_code}\\b`), "so is the order number");
  });

  it("prices excluding GST add GST on top in the total", async () => {
    await ownerDb.shop.update({ where: { id: S.shopId }, data: { prices_include_gst: false } });
    const t4 = await addTable(S.shopId, "T4");
    const a = (await order([{ item_id: S.itemId, qty: 1 }], randomUUID(), { token: t4.token })).json();
    const s = (await app.inject({ method: "GET", url: `/order/${a.public_id}/status.json` })).json();
    await ownerDb.shop.update({ where: { id: S.shopId }, data: { prices_include_gst: true } });
    assert.deepEqual([s.bill.subtotal, s.bill.gst, s.bill.total], ["180.00", "9.00", "189.00"]);
  });

  it("404s unknown and malformed order ids", async () => {
    assert.equal((await app.inject({ method: "GET", url: "/order/AAAAAAAAAAAA" })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: "/order/../etc" })).statusCode, 404);
  });
});

import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildServer } from "../src/server.js";
import { prisma } from "../src/db/client.js";
import { businessDate } from "../src/lib/businessDay.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { addItem, addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
let S: Fixture;
let owner: string;
let worker: string;
let cid = "";
let momo: string;
const tables: Record<string, { id: string; token: string }> = {};
const routeTable: { method: string; url: string }[] = [];

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const cookieOf = (res: LightMyRequestResponse, name: string) =>
  (res.cookies as { name: string; value: string }[]).find((c) => c.name === name)!.value;
const get = (url: string, t = owner) => app.inject({ method: "GET", url, headers: bearer(t) });

async function order(label: string, items: { item_id: string; qty: number }[]) {
  tables[label] ??= await addTable(S.shopId, label);
  const t = tables[label]!;
  if (!cid) cid = cookieOf(await app.inject({ method: "GET", url: `/m/${S.slug}/t/${t.token}` }), "cid");
  const res = await app.inject({ method: "POST", url: `/m/${S.slug}/t/${t.token}/orders`, cookies: { cid }, payload: { client_ref: randomUUID(), items } });
  assert.equal(res.statusCode, 201, res.body);
  return ownerDb.order.findUniqueOrThrow({ where: { public_id: res.json().public_id } });
}
async function move(id: string, from: string, to: string, reason?: string) {
  const r = await app.inject({ method: "POST", url: `/staff/orders/${id}/transition`, headers: bearer(worker), payload: { action_id: randomUUID(), from, to, reason } });
  assert.equal(r.statusCode, 200, r.body);
}
async function serve(id: string) {
  await move(id, "pending", "preparing");
  await move(id, "preparing", "served");
}
async function closeBill(sessionId: string, method: string, payment_app?: string) {
  const r = await app.inject({ method: "POST", url: `/staff/sessions/${sessionId}/close`, headers: bearer(worker), payload: { payment_method: method, payment_app } });
  assert.equal(r.statusCode, 200, r.body);
}

before(async () => {
  S = await createShop("4321");
  momo = await addItem(S.shopId, "Veg Momo", "120.00");
  app = await buildServer({
    onRoute: (r) => {
      for (const m of [r.method].flat()) routeTable.push({ method: m, url: r.url });
    },
  });
  await app.ready();
  owner = (await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: S.ownerEmail, password: S.ownerPassword } })).json().access_token;
  const reg = await app.inject({ method: "POST", url: "/auth/devices", headers: bearer(owner), payload: { label: "Counter" } });
  worker = (await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv: cookieOf(reg, "dv") }, payload: { pin: S.pin } })).json().access_token;
});
beforeEach(() => resetRateLimits());
after(async () => {
  await app.close();
  await dropShop(S.shopId);
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("owner-only surface", () => {
  it("every /owner API route answers 403 to a worker token", async () => {
    // The static UI shell (/owner, /owner/, app.js, app.css) is public; every other /owner route is API.
    const routes = routeTable
      .filter((r) => r.url.startsWith("/owner/") && r.method !== "HEAD" && !/\.(js|css)$/.test(r.url) && r.url !== "/owner/")
      .map((r) => ({ path: r.url, method: r.method }));
    assert.ok(routes.length >= 15, `found only ${routes.length} owner routes`);
    for (const r of routes) {
      const url = r.path.replace(":id", randomUUID()).replace(":date", "2026-01-01");
      const res = await app.inject({ method: r.method as "GET", url, headers: bearer(worker), payload: r.method === "GET" || r.method === "DELETE" ? undefined : {} });
      assert.equal(res.statusCode, 403, `${r.method} ${url} -> ${res.statusCode}`);
    }
  });

  it("staff responses never carry revenue or reconciliation figures", async () => {
    const snap = await get("/staff/snapshot", worker);
    assert.doesNotMatch(snap.body, /served_revenue|variance|billed_total|revenue_by|gst_due|expected/);
  });

  it("the owner UI shell is served", async () => {
    const res = await app.inject({ method: "GET", url: "/owner/" });
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /\/owner\/app\.js/);
  });
});

describe("one-number reconciliation", () => {
  let today: string;
  let cancelledCode: string;

  before(async () => {
    today = businessDate(new Date(), 240);
    const a = await order("A", [{ item_id: S.itemId, qty: 2 }]); // 360 cash
    await serve(a.id);
    await closeBill(a.session_id, "cash");
    const b = await order("B", [{ item_id: momo, qty: 1 }]); // 120 online, DK Bank
    await serve(b.id);
    await closeBill(b.session_id, "online", "dk");
    const c = await order("C", [{ item_id: S.itemId, qty: 1 }]); // 180 served, table still open
    await serve(c.id);
    const d = await order("D", [{ item_id: momo, qty: 3 }]); // accepted then cancelled: the fraud signature
    await move(d.id, "pending", "preparing");
    await move(d.id, "preparing", "cancelled", "Customer changed their mind");
    cancelledCode = d.short_code;
    const e = await order("E", [{ item_id: momo, qty: 1 }]); // cancelled before accept: noise
    await move(e.id, "pending", "cancelled", "Duplicate order");
  });

  it("before figures are entered the day is 'incomplete' with the served breakdown", async () => {
    const d = (await get("/owner/reconcile")).json();
    assert.equal(d.date, today);
    assert.equal(d.status, "incomplete");
    assert.equal(d.served_revenue, "660.00");
    assert.deepEqual([d.billed.cash, d.billed.online, d.unbilled_served.value], ["360.00", "120.00", "180.00"]);
    assert.deepEqual(d.billed.online_apps, [{ app: "dk", label: "DK Bank", total: "120.00" }]);
    assert.equal(d.expected.bank, "120.00");
    assert.equal(d.variance, null);
  });

  it("staff declare cash blind, once", async () => {
    const r = await app.inject({ method: "POST", url: "/staff/cash-declaration", headers: bearer(worker), payload: { amount: "340" } });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(Object.keys(r.json()).sort(), ["date", "recorded"], "no expected figure leaks to staff");
    const again = await app.inject({ method: "POST", url: "/staff/cash-declaration", headers: bearer(worker), payload: { amount: "360" } });
    assert.equal(again.json().error.code, "ALREADY_DECLARED");
  });

  it("owner enters the bank figure and gets ONE variance number", async () => {
    const r = await app.inject({ method: "PUT", url: `/owner/reconcile/${today}`, headers: bearer(owner), payload: { bank_credited: "120.00" } });
    assert.equal(r.statusCode, 200, r.body);
    const d = r.json();
    assert.equal(d.variance, "-200.00"); // 340 + 120 - 660
    assert.equal(d.status, "short");
    assert.equal(d.received.cash_declared, "340.00");
  });

  it("dashboard: served revenue, top dishes, cancellations split before/after accept", async () => {
    const d = (await get(`/owner/dashboard?from=${today}&to=${today}`)).json();
    assert.equal(d.served.value, "660.00");
    assert.equal(d.served.orders, 3);
    assert.deepEqual(d.cancellations, { before_accept: 1, after_accept: 1 });
    assert.equal(d.top_items[0].name, "Ema Datshi " + S.slug.slice(5));
    assert.equal(d.revenue_by_day[0].date, today);
    assert.equal(d.billing.billed_total, "480.00");
  });

  it("fraud view: per-staff rates and every post-accept cancellation with its reason", async () => {
    const d = (await get(`/owner/fraud?from=${today}&to=${today}`)).json();
    const staff = d.per_staff.find((s: { device: string | null }) => s.device === "Counter");
    assert.equal(staff.cancel_post, 1);
    assert.equal(staff.cancel_pre, 1);
    assert.equal(d.cancellations_after_accept.length, 1);
    const c = d.cancellations_after_accept[0];
    assert.deepEqual([c.short_code, c.reason, c.value, c.device], [cancelledCode, "Customer changed their mind", "360.00", "Counter"]);
    assert.equal(d.by_hour.reduce((a: number, h: { after_accept: number }) => a + h.after_accept, 0), 1);
  });

  it("rejects bad dates and over-long ranges", async () => {
    assert.equal((await get("/owner/reconcile?date=yesterday")).statusCode, 400);
    assert.equal((await get("/owner/dashboard?from=2020-01-01&to=2026-01-01")).statusCode, 400);
  });
});

describe("business-day cutoff", () => {
  it("a 01:30 sale belongs to the previous evening's business day", async () => {
    const o = await order("Late", [{ item_id: momo, qty: 1 }]);
    await serve(o.id);
    await ownerDb.order.update({ where: { id: o.id }, data: { created_at: new Date("2026-03-10T19:30:00Z") } }); // 01:30, 11 Mar, Thimphu
    const prev = (await get("/owner/dashboard?from=2026-03-10&to=2026-03-10")).json();
    const next = (await get("/owner/dashboard?from=2026-03-11&to=2026-03-11")).json();
    assert.equal(prev.served.value, "120.00");
    assert.equal(next.served.value, "0.00");
  });
});

describe("order history", () => {
  it("cursor pagination walks every order exactly once, newest first", async () => {
    const total = await ownerDb.order.count({ where: { shop_id: S.shopId } });
    const seen: string[] = [];
    let cursor: string | null = null;
    let prevAt = Infinity;
    do {
      const r = (await get(`/owner/orders?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)).json();
      for (const o of r.orders) {
        const at = Date.parse(o.created_at);
        assert.ok(at <= prevAt, "newest first");
        prevAt = at;
        seen.push(o.id);
      }
      cursor = r.next_cursor;
    } while (cursor);
    assert.equal(seen.length, total);
    assert.equal(new Set(seen).size, total);
  });

  it("rejects a garbage cursor", async () => {
    assert.equal((await get("/owner/orders?cursor=bm90LWEtY3Vyc29y")).statusCode, 400);
  });
});

describe("menu editing", () => {
  it("adds, refuses duplicates, edits price for new orders only, soft-deletes and allows re-adding", async () => {
    const add = await app.inject({ method: "POST", url: "/owner/menu", headers: bearer(owner), payload: { name: "Kewa Datshi", price: "160", category: "Mains", is_veg: true } });
    assert.equal(add.statusCode, 201, add.body);
    const id = add.json().item.id;
    assert.equal((await app.inject({ method: "POST", url: "/owner/menu", headers: bearer(owner), payload: { name: "Kewa Datshi", price: "1", category: "x" } })).statusCode, 409);

    const o = await order("M", [{ item_id: id, qty: 1 }]);
    const patch = await app.inject({ method: "PATCH", url: `/owner/menu/${id}`, headers: bearer(owner), payload: { price: "175.50" } });
    assert.equal(patch.json().item.price, "175.5");
    const line = await ownerDb.orderItem.findFirstOrThrow({ where: { order_id: o.id } });
    assert.equal(line.price_snapshot.toFixed(2), "160.00");

    assert.equal((await app.inject({ method: "DELETE", url: `/owner/menu/${id}`, headers: bearer(owner) })).statusCode, 204);
    const menuPage = await app.inject({ method: "GET", url: `/m/${S.slug}/t/${tables.M!.token}` });
    assert.doesNotMatch(menuPage.body, /data-name="Kewa Datshi"/, "no longer offered (it stays on the running bill it was ordered on)");
    const again = await app.inject({ method: "POST", url: "/owner/menu", headers: bearer(owner), payload: { name: "Kewa Datshi", price: "165", category: "Mains" } });
    assert.equal(again.statusCode, 201);
  });

  it("validates prices", async () => {
    const r = await app.inject({ method: "POST", url: "/owner/menu", headers: bearer(owner), payload: { name: "Free lunch", price: "-5", category: "x" } });
    assert.equal(r.statusCode, 400);
  });
});

describe("tables and QR codes", () => {
  it("regenerating a QR kills the old printout at once", async () => {
    const add = await app.inject({ method: "POST", url: "/owner/tables", headers: bearer(owner), payload: { label: "Q1" } });
    assert.equal(add.statusCode, 201);
    const id = add.json().table.id;
    const list = (await get("/owner/tables")).json().tables;
    const oldUrl = new URL(list.find((t: { id: string }) => t.id === id).url);
    assert.equal((await app.inject({ method: "GET", url: oldUrl.pathname })).statusCode, 200);

    const regen = (await app.inject({ method: "POST", url: `/owner/tables/${id}/regenerate`, headers: bearer(owner) })).json().table;
    assert.equal(regen.token_version, 2);
    assert.equal((await app.inject({ method: "GET", url: oldUrl.pathname })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: new URL(regen.url).pathname })).statusCode, 200);

    const svg = await get(`/owner/tables/${id}/qr.svg`);
    assert.match(svg.headers["content-type"] as string, /image\/svg\+xml/);
    assert.match(svg.body, /<svg/);
    const sheet = await get("/owner/tables/qr-sheet");
    assert.match(sheet.body, /<div class="tn">Q1<\/div>/);
    assert.match(sheet.body, />MENU</);
    assert.match(sheet.body, /not a payment code/);
    assert.ok(sheet.body.includes(new URL(regen.short_url).host + new URL(regen.short_url).pathname), "fallback URL printed");
  });

  it("short /q/ link redirects to the table menu, and dies with regenerate or deactivate", async () => {
    const add = await app.inject({ method: "POST", url: "/owner/tables", headers: bearer(owner), payload: { label: "Q2" } });
    const id = add.json().table.id;
    const row = (await get("/owner/tables")).json().tables.find((t: { id: string }) => t.id === id);
    const short = new URL(row.short_url);
    assert.match(short.pathname, /^\/q\/[A-Za-z0-9_-]{16}$/);
    assert.ok(row.short_url.length < row.url.length, "short link is shorter");

    const r = await app.inject({ method: "GET", url: short.pathname });
    assert.equal(r.statusCode, 302);
    assert.equal(r.headers.location, new URL(row.url).pathname);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal((await app.inject({ method: "GET", url: r.headers.location as string })).statusCode, 200);

    assert.equal((await app.inject({ method: "GET", url: "/q/not-a-token" })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: "/q/AAAAAAAAAAAAAAAAAAAAAA" })).statusCode, 404);

    await app.inject({ method: "PATCH", url: `/owner/tables/${id}`, headers: bearer(owner), payload: { active: false } });
    assert.equal((await app.inject({ method: "GET", url: short.pathname })).statusCode, 404);
    await app.inject({ method: "PATCH", url: `/owner/tables/${id}`, headers: bearer(owner), payload: { active: true } });
    assert.equal((await app.inject({ method: "GET", url: short.pathname })).statusCode, 302);

    const regen = (await app.inject({ method: "POST", url: `/owner/tables/${id}/regenerate`, headers: bearer(owner) })).json().table;
    assert.equal((await app.inject({ method: "GET", url: short.pathname })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: new URL(regen.short_url).pathname })).statusCode, 302);
  });

  it("QR codes encode the short link at error-correction level Q", async () => {
    const { qrSvg } = await import("../src/owner/tables.js");
    const svg = await qrSvg("https://menu.example.bt/q/AbUw9UOOns4bXvycpiQZAw");
    const QRCode = (await import("qrcode")).default;
    const atQ = QRCode.create("https://menu.example.bt/q/AbUw9UOOns4bXvycpiQZAw", { errorCorrectionLevel: "Q" });
    const side = atQ.modules.size + 8; // margin 4 each side
    assert.ok(svg.includes(`viewBox="0 0 ${side} ${side}"`), "rendered at level Q with a 4-module quiet zone");
    assert.ok(atQ.version <= 5, "short link keeps the code coarse enough to scan from a worn sticker");
  });
});

describe("shop settings", () => {
  it("requires a TIN for GST registration and locks the prefix once invoices exist", async () => {
    const bad = await app.inject({ method: "PATCH", url: "/owner/shop", headers: bearer(owner), payload: { gst_registered: true } });
    assert.equal(bad.json().error.code, "TIN_REQUIRED");
    const ok = await app.inject({ method: "PATCH", url: "/owner/shop", headers: bearer(owner), payload: { gst_registered: true, tin: "TEST-TIN-9", invoice_prefix: "TS", business_day_cutoff: 300 } });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().shop.business_day_cutoff, 300);

    const o = await order("P", [{ item_id: momo, qty: 1 }]);
    await serve(o.id);
    await closeBill(o.session_id, "cash");
    const locked = await app.inject({ method: "PATCH", url: "/owner/shop", headers: bearer(owner), payload: { invoice_prefix: "XX" } });
    assert.equal(locked.json().error.code, "PREFIX_LOCKED");
  });
});

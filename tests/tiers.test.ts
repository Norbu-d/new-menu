import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse, RouteOptions } from "fastify";
import { buildServer } from "../src/server.js";
import { prisma } from "../src/db/client.js";
import { config } from "../src/config.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { replaceSinkForTests, SinkDeliveryError, type SinkOrder } from "../src/sink/index.js";
import { resetSinkMemory } from "../src/sink/forward.js";
import { formatTelegram, telegramSink } from "../src/sink/telegram.js";
import { requireFullTier } from "../src/tiers/gate.js";
import { addItem, addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
const routes: RouteOptions[] = [];
let M: Fixture; // menu_only
let K: Fixture; // sink
let mTable: { token: string };
let kTable: { token: string; label: string };
let soldOut: string;
let mOwner: string;
let kOwner: string;
let cid: string;
let sent: { target: string; order: SinkOrder }[] = [];
let failNext = false;
let restoreSink: () => void;

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const cookieOf = (res: LightMyRequestResponse, name: string) =>
  (res.cookies as { name: string; value: string }[]).find((c) => c.name === name)?.value;
const login = async (f: Fixture) =>
  (await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: f.ownerEmail, password: f.ownerPassword } })).json().access_token as string;
const order = (f: Fixture, token: string, items: { item_id: string; qty: number; note?: string }[], ref = randomUUID()) =>
  app.inject({ method: "POST", url: `/m/${f.slug}/t/${token}/orders`, cookies: { cid }, payload: { client_ref: ref, items } });

before(async () => {
  app = await buildServer({ onRoute: (r) => void routes.push(r) });
  await app.ready();
  M = await createShop();
  K = await createShop();
  await ownerDb.shop.update({ where: { id: M.shopId }, data: { tier: "menu_only" } });
  await ownerDb.shop.update({ where: { id: K.shopId }, data: { tier: "sink", sink_kind: "telegram", sink_target: "-1001234567890" } });
  mTable = await addTable(M.shopId, "M1");
  kTable = await addTable(K.shopId, "K7");
  soldOut = await addItem(K.shopId, "Ema Datshi", "150.00", { available: false });
  mOwner = await login(M);
  kOwner = await login(K);
  const page = await app.inject({ method: "GET", url: `/m/${K.slug}/t/${kTable.token}` });
  cid = cookieOf(page, "cid")!;
  restoreSink = replaceSinkForTests("telegram", {
    async send(target, o) {
      if (failNext) {
        failNext = false;
        throw new SinkDeliveryError("telegram 400: chat not found");
      }
      sent.push({ target, order: o });
    },
  });
});

beforeEach(() => {
  resetRateLimits();
  resetSinkMemory();
  sent = [];
  failNext = false;
});

after(async () => {
  restoreSink();
  await dropShop(M.shopId);
  await dropShop(K.shopId);
  await app.close();
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("tier gate", () => {
  it("gates exactly the staff board, billing and stored-order reports, always after an auth guard", () => {
    const key = (r: RouteOptions) => `${[r.method].flat().filter((m) => m !== "HEAD").join(",")} ${r.url}`;
    const gated = routes.filter((r) => [r.preHandler ?? []].flat().includes(requireFullTier as never));
    // Fastify's automatic HEAD twin of each GET is gated too; compare the explicit routes.
    assert.ok(gated.filter((r) => r.method === "HEAD").every((h) => gated.some((g) => g.url === h.url && [g.method].flat().includes("GET"))));
    const explicit = gated.filter((r) => r.method !== "HEAD");
    assert.deepEqual(explicit.map(key).sort(), [
      "GET /owner/dashboard", "GET /owner/fraud", "GET /owner/orders", "GET /owner/reconcile",
      "GET /owner/sessions/:id/credit-note", "GET /owner/sessions/:id/credit-note.escpos", "GET /owner/sessions/:id/credit-note.pdf",
      "GET /staff/sessions/:id/bill", "GET /staff/sessions/:id/bill.escpos", "GET /staff/sessions/:id/bill.pdf", "GET /staff/snapshot",
      "POST /owner/sessions/:id/credit-note", "POST /staff/cash-declaration", "POST /staff/events/ticket",
      "GET /owner/menu/:id/stock", "PUT /owner/menu/:id/stock", "POST /staff/counter-sales", "POST /staff/counter-sales/quote", "POST /staff/menu/:id/availability", "POST /staff/orders/:id/lines/:lineId/remove", "POST /staff/orders/:id/transition", "POST /staff/orders/:id/drinks-first", "POST /staff/orders/:id/move", "POST /staff/sessions/:id/guests", "POST /staff/sessions/:id/close",
      "POST /staff/sessions/:id/payments", "POST /staff/sessions/:id/payments/:paymentId/remove",
      "PUT /staff/shop/closed",
      "POST /staff/sessions/:id/void", "PUT /owner/reconcile/:date",
      "GET /owner/pickup", "GET /owner/pickup/poster", "GET /owner/pickup/qr.svg", "PATCH /owner/pickup", "POST /owner/pickup/new-code",
      "PUT /staff/phone-orders/:id", "POST /staff/phone-orders/:id/start", "POST /staff/phone-orders/:id/cancel", "POST /staff/orders/:id/seat",
      "POST /staff/orders/:id/call", "POST /staff/orders/:id/ready", "POST /staff/pickup/:id/accept", "POST /staff/pickup/:id/cancel", "POST /staff/pickup/:id/collect", "POST /staff/pickup/:id/pay",
    ].sort());
    for (const r of gated) {
      const chain = [r.preHandler].flat();
      assert.ok(chain.length >= 2 && chain.at(-1) === requireFullTier, `${key(r)}: auth guard first, tier check last`);
    }
  });

  it("lite tiers get UPGRADE_REQUIRED on reports and the board, but keep menu, tables and settings", async () => {
    for (const t of [mOwner, kOwner]) {
      for (const url of ["/owner/dashboard", "/owner/orders", "/owner/fraud", "/staff/snapshot"]) {
        const r = await app.inject({ method: "GET", url, headers: bearer(t) });
        assert.equal(r.statusCode, 403, url);
        assert.equal(r.json().error.code, "UPGRADE_REQUIRED", url);
      }
      for (const url of ["/owner/menu", "/owner/tables", "/owner/shop"]) {
        assert.equal((await app.inject({ method: "GET", url, headers: bearer(t) })).statusCode, 200, url);
      }
    }
    // Unauthenticated still gets 401, not a tier answer: the guard runs first.
    assert.equal((await app.inject({ method: "GET", url: "/owner/dashboard" })).statusCode, 401);
  });

  it("owners cannot change their own tier", async () => {
    const r = await app.inject({ method: "PATCH", url: "/owner/shop", headers: bearer(mOwner), payload: { tier: "full" } });
    assert.equal(r.statusCode, 200);
    assert.equal(r.json().shop.tier, "menu_only");
    assert.equal((await ownerDb.shop.findUniqueOrThrow({ where: { id: M.shopId } })).tier, "menu_only");
  });
});

describe("menu-only tier", () => {
  it("shows the menu without any ordering UI", async () => {
    const r = await app.inject({ method: "GET", url: `/m/${M.slug}/t/${mTable.token}` });
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /Please order with the staff/);
    assert.doesNotMatch(r.body, /id="send"|data-d="1"|sessionStorage|\/orders'/);
  });

  it("refuses orders server-side, not just by hiding the button", async () => {
    const r = await order(M, mTable.token, [{ item_id: M.itemId, qty: 1 }]);
    assert.equal(r.statusCode, 403);
    assert.equal(r.json().error.code, "ORDERING_DISABLED");
    assert.equal(await ownerDb.order.count({ where: { shop_id: M.shopId } }), 0);
  });
});

describe("sink tier", () => {
  it("prices server-side, forwards once, stores nothing, and sends the customer back with a ref", async () => {
    const ref = randomUUID();
    const r = await order(K, kTable.token, [{ item_id: K.itemId, qty: 2, note: "less chilli" }, { item_id: K.itemId, qty: 1, note: "less chilli" }], ref);
    assert.equal(r.statusCode, 201, r.body);
    const j = r.json();
    assert.equal(j.forwarded, true);
    assert.match(j.ref, /^[A-Z0-9]{4}$/);
    assert.equal(j.status_url, `/m/${K.slug}/t/${kTable.token}?sent=${j.ref}`);

    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.target, "-1001234567890");
    const item = await ownerDb.menuItem.findUniqueOrThrow({ where: { id: K.itemId } });
    assert.equal(sent[0]!.order.table_label, "K7");
    assert.deepEqual(sent[0]!.order.lines, [{ name: item.name, qty: 3, note: "less chilli", line_total: item.price.mul(3).toFixed(2) }]);
    assert.equal(sent[0]!.order.total, item.price.mul(3).toFixed(2));
    assert.equal(await ownerDb.order.count({ where: { shop_id: K.shopId } }), 0);
    assert.equal(await ownerDb.tableSession.count({ where: { shop_id: K.shopId } }), 0);

    // flaky-4G retry of the same cart: same ref, no second message
    const again = await order(K, kTable.token, [{ item_id: K.itemId, qty: 3 }], ref);
    assert.equal(again.statusCode, 200);
    assert.equal(again.json().ref, j.ref);
    assert.equal(sent.length, 1);

    const page = await app.inject({ method: "GET", url: j.status_url, cookies: { cid } });
    assert.match(page.body, new RegExp(`Order ${j.ref} sent to the counter`));
    assert.doesNotMatch(page.body, /class="card bill"/);
  });

  it("concurrent duplicate taps send one message", async () => {
    const ref = randomUUID();
    const rs = await Promise.all([1, 2, 3].map(() => order(K, kTable.token, [{ item_id: K.itemId, qty: 1 }], ref)));
    assert.equal(new Set(rs.map((r) => r.json().ref)).size, 1);
    assert.equal(sent.length, 1);
  });

  it("refuses sold-out items before sending anything", async () => {
    const r = await order(K, kTable.token, [{ item_id: soldOut, qty: 1 }]);
    assert.equal(r.statusCode, 409);
    assert.equal(sent.length, 0);
  });

  it("a failed delivery tells the customer and lets the same cart really retry", async () => {
    const ref = randomUUID();
    failNext = true;
    const r = await order(K, kTable.token, [{ item_id: K.itemId, qty: 1 }], ref);
    assert.equal(r.statusCode, 502);
    assert.equal(r.json().error.code, "SINK_FAILED");
    assert.doesNotMatch(r.body, /chat not found/); // internal reason stays in the log
    const retry = await order(K, kTable.token, [{ item_id: K.itemId, qty: 1 }], ref);
    assert.equal(retry.statusCode, 201);
    assert.equal(sent.length, 1);
  });

  it("ignores a forged ?sent= value", async () => {
    const page = await app.inject({ method: "GET", url: `/m/${K.slug}/t/${kTable.token}?sent=%3Cscript%3E`, cookies: { cid } });
    assert.doesNotMatch(page.body, /class="card sent"/);
    assert.doesNotMatch(page.body, /<script>/);
  });

  it("owner sets the chat id (validated) and sends a test message", async () => {
    const bad = await app.inject({ method: "PATCH", url: "/owner/shop", headers: bearer(kOwner), payload: { sink_kind: "telegram", sink_target: "https://evil.example" } });
    assert.equal(bad.statusCode, 400);
    const ok = await app.inject({ method: "PATCH", url: "/owner/shop", headers: bearer(kOwner), payload: { sink_kind: "telegram", sink_target: "-1009876543210" } });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.json().shop.sink_target, "-1009876543210");
    const t = await app.inject({ method: "POST", url: "/owner/shop/sink-test", headers: bearer(kOwner) });
    assert.equal(t.statusCode, 200, t.body);
    assert.equal(sent.at(-1)!.order.test, true);
    assert.equal(sent.at(-1)!.target, "-1009876543210");
    await ownerDb.shop.update({ where: { id: K.shopId }, data: { sink_target: "-1001234567890" } });
  });

  it("without a destination, ordering says so instead of losing the order", async () => {
    await ownerDb.shop.update({ where: { id: K.shopId }, data: { sink_target: null } });
    const r = await order(K, kTable.token, [{ item_id: K.itemId, qty: 1 }]);
    assert.equal(r.statusCode, 503);
    assert.equal(r.json().error.code, "SINK_NOT_SET_UP");
    await ownerDb.shop.update({ where: { id: K.shopId }, data: { sink_target: "-1001234567890" } });
  });
});

describe("telegram adapter", () => {
  const sample: SinkOrder = {
    shop_name: "Tashi <Café>", table_label: "T<1>", ref: "AC3D", total: "240.00", placed_at: new Date("2026-12-11T06:30:00Z"),
    lines: [{ name: "Fish & <b>Chips</b>", qty: 2, note: "no <i>salt</i>", line_total: "240.00" }],
  };

  it("escapes everything customers or owners typed", () => {
    const text = formatTelegram(sample);
    assert.match(text, /Fish &amp; &lt;b&gt;Chips&lt;\/b&gt;/);
    assert.match(text, /no &lt;i&gt;salt&lt;\/i&gt;/);
    assert.match(text, /Table T&lt;1&gt;/);
    assert.match(text, /12:30/); // Asia/Thimphu, UTC+6
    assert.match(text, /Total Nu 240\.00/);
  });

  it("keeps the bot token server-side and out of errors", async () => {
    const cfg = config as { TELEGRAM_BOT_TOKEN?: string };
    const prevToken = cfg.TELEGRAM_BOT_TOKEN;
    const prevFetch = globalThis.fetch;
    const token = "123456789:" + "S".repeat(35);
    try {
      cfg.TELEGRAM_BOT_TOKEN = undefined;
      await assert.rejects(telegramSink.send("-100123", sample), /not configured/);

      cfg.TELEGRAM_BOT_TOKEN = token;
      let seen: { url: string; body: Record<string, unknown> } | null = null;
      globalThis.fetch = (async (url: string, init: RequestInit) => {
        seen = { url, body: JSON.parse(String(init.body)) };
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;
      await telegramSink.send("-100123", sample);
      assert.equal(seen!.url, `https://api.telegram.org/bot${token}/sendMessage`);
      assert.equal(seen!.body.chat_id, "-100123");
      assert.equal(seen!.body.parse_mode, "HTML");

      globalThis.fetch = (async (url: string) => {
        throw new TypeError(`fetch failed for ${url}`);
      }) as typeof fetch;
      const err = await telegramSink.send("-100123", sample).catch((e: Error) => e);
      assert.ok(err instanceof SinkDeliveryError);
      assert.ok(!err.message.includes(token) && !err.message.includes("S".repeat(35)), "token never in the error");

      await assert.rejects(telegramSink.send("https://evil.example", sample), /invalid chat id/);
    } finally {
      cfg.TELEGRAM_BOT_TOKEN = prevToken;
      globalThis.fetch = prevFetch;
    }
  });
});

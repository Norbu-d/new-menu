import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildServer } from "../src/server.js";
import { prisma } from "../src/db/client.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { publish } from "../src/events/bus.js";
import { addItem, addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
let S: Fixture;
let B: Fixture;
let ownerToken: string;
let workerToken: string;
let dv: string;
let cid: string;
let table: { id: string; token: string; label: string };
let momo: string;

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const cookieOf = (res: LightMyRequestResponse, name: string) =>
  (res.cookies as { name: string; value: string }[]).find((c) => c.name === name)!.value;

async function placeOrder(f = S, token = table.token, item = momo): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: `/m/${f.slug}/t/${token}/orders`,
    cookies: { cid },
    payload: { client_ref: randomUUID(), items: [{ item_id: item, qty: 1 }] },
  });
  assert.equal(res.statusCode, 201, res.body);
  const o = await ownerDb.order.findUniqueOrThrow({ where: { public_id: res.json().public_id } });
  return o.id;
}
function transition(id: string, body: Record<string, unknown>, token = workerToken) {
  return app.inject({ method: "POST", url: `/staff/orders/${id}/transition`, headers: bearer(token), payload: { action_id: randomUUID(), ...body } });
}

before(async () => {
  S = await createShop("2580");
  B = await createShop("9999");
  table = await addTable(S.shopId, "T1");
  momo = await addItem(S.shopId, "Veg Momo", "120.00");
  app = await buildServer({ sse: { maxStreamMs: 60_000 } });
  await app.ready();

  const login = await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: S.ownerEmail, password: S.ownerPassword } });
  ownerToken = login.json().access_token;
  const reg = await app.inject({ method: "POST", url: "/auth/devices", headers: bearer(ownerToken), payload: { label: "Kitchen" } });
  dv = cookieOf(reg, "dv");
  const pin = await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: S.pin } });
  workerToken = pin.json().access_token;
  cid = cookieOf(await app.inject({ method: "GET", url: `/m/${S.slug}/t/${table.token}` }), "cid");
});
beforeEach(() => resetRateLimits());
after(async () => {
  await app.close();
  await dropShop(S.shopId);
  await dropShop(B.shopId);
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("order board transitions", () => {
  let orderId: string;
  const acceptId = randomUUID();

  it("snapshot lists new orders with table label and items", async () => {
    orderId = await placeOrder();
    const res = await app.inject({ method: "GET", url: "/staff/snapshot", headers: bearer(workerToken) });
    assert.equal(res.statusCode, 200);
    const o = res.json().orders.find((x: { id: string }) => x.id === orderId);
    assert.equal(o.status, "pending");
    assert.equal(o.table, "T1");
    assert.equal(o.items[0].name_snapshot, "Veg Momo");
    assert.ok(res.json().menu.length >= 2);
  });

  it("accept records accepted_at and an event with actor + device", async () => {
    const res = await app.inject({ method: "POST", url: `/staff/orders/${orderId}/transition`, headers: bearer(workerToken), payload: { action_id: acceptId, from: "pending", to: "preparing" } });
    assert.equal(res.statusCode, 200, res.body);
    const o = await ownerDb.order.findUniqueOrThrow({ where: { id: orderId }, include: { events: { orderBy: { created_at: "asc" } } } });
    assert.equal(o.status, "preparing");
    assert.ok(o.accepted_at);
    const ev = o.events.at(-1)!;
    assert.equal(ev.id, acceptId, "client-generated action id becomes the event id");
    assert.equal(ev.from_status, "pending");
    assert.ok(ev.actor_user_id && ev.device_id);
  });

  it("replaying the same offline action is a no-op success", async () => {
    const res = await app.inject({ method: "POST", url: `/staff/orders/${orderId}/transition`, headers: bearer(workerToken), payload: { action_id: acceptId, from: "pending", to: "preparing" } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().replay, true);
    assert.equal(await ownerDb.orderEvent.count({ where: { order_id: orderId } }), 2);
  });

  it("a stale action (someone else already moved it) gets 409 STALE with the current status", async () => {
    const res = await transition(orderId, { from: "pending", to: "cancelled", reason: "duplicate" });
    assert.equal(res.statusCode, 409);
    assert.deepEqual([res.json().error.code, res.json().error.current], ["STALE", "preparing"]);
  });

  it("rejects illegal transitions and reasonless cancels", async () => {
    assert.equal((await transition(orderId, { from: "preparing", to: "pending" })).statusCode, 409);
    const noReason = await transition(orderId, { from: "preparing", to: "cancelled" });
    assert.equal(noReason.statusCode, 400);
  });

  it("cancel after preparing is recorded as from_status=preparing (the fraud signature)", async () => {
    const res = await transition(orderId, { from: "preparing", to: "cancelled", reason: "Customer changed their mind" });
    assert.equal(res.statusCode, 200);
    const ev = await ownerDb.orderEvent.findFirstOrThrow({ where: { order_id: orderId, to_status: "cancelled" } });
    assert.equal(ev.from_status, "preparing");
    assert.equal(ev.reason, "Customer changed their mind");
    const o = await ownerDb.order.findUniqueOrThrow({ where: { id: orderId } });
    assert.ok(o.completed_at);
  });

  it("only the owner can cancel an order that was already served", async () => {
    const id = await placeOrder();
    await transition(id, { from: "pending", to: "preparing" });
    await transition(id, { from: "preparing", to: "served" });
    const w = await transition(id, { from: "served", to: "cancelled", reason: "wrong table" });
    assert.equal(w.statusCode, 403);
    const o = await transition(id, { from: "served", to: "cancelled", reason: "wrong table" }, ownerToken);
    assert.equal(o.statusCode, 200);
  });

  it("cannot touch another shop's order", async () => {
    const bTable = await addTable(B.shopId, "T1");
    const bCid = cookieOf(await app.inject({ method: "GET", url: `/m/${B.slug}/t/${bTable.token}` }), "cid");
    const r = await app.inject({ method: "POST", url: `/m/${B.slug}/t/${bTable.token}/orders`, cookies: { cid: bCid }, payload: { client_ref: randomUUID(), items: [{ item_id: B.itemId, qty: 1 }] } });
    const bOrder = await ownerDb.order.findUniqueOrThrow({ where: { public_id: r.json().public_id } });
    const res = await transition(bOrder.id, { from: "pending", to: "cancelled", reason: "sneaky" });
    assert.equal(res.statusCode, 404);
    assert.equal((await ownerDb.order.findUniqueOrThrow({ where: { id: bOrder.id } })).status, "pending");
  });

  it("staff routes require a token", async () => {
    assert.equal((await app.inject({ method: "GET", url: "/staff/snapshot" })).statusCode, 401);
  });
});

describe("sold-out toggle", () => {
  it("marks an item unavailable and customers can no longer order it", async () => {
    const res = await app.inject({ method: "POST", url: `/staff/menu/${momo}/availability`, headers: bearer(workerToken), payload: { available: false } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().item.available, false);
    const order = await app.inject({ method: "POST", url: `/m/${S.slug}/t/${table.token}/orders`, cookies: { cid }, payload: { client_ref: randomUUID(), items: [{ item_id: momo, qty: 1 }] } });
    assert.equal(order.statusCode, 409);
    await app.inject({ method: "POST", url: `/staff/menu/${momo}/availability`, headers: bearer(workerToken), payload: { available: true } });
  });

  it("cannot toggle another shop's item", async () => {
    const res = await app.inject({ method: "POST", url: `/staff/menu/${B.itemId}/availability`, headers: bearer(workerToken), payload: { available: false } });
    assert.equal(res.statusCode, 404);
  });
});

describe("SSE live board", () => {
  let base: string;
  before(async () => {
    await app.listen({ port: 0, host: "127.0.0.1" });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });

  function openStream(ticket: string) {
    const events: { event: string; data: unknown }[] = [];
    let buf = "";
    let status = 0;
    let ended = false;
    const waiters: (() => void)[] = [];
    const req = http.get(`${base}/staff/events?ticket=${encodeURIComponent(ticket)}`, (res) => {
      status = res.statusCode ?? 0;
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (ev) events.push({ event: ev, data: data ? JSON.parse(data) : null });
        }
        waiters.splice(0).forEach((w) => w());
      });
      res.on("end", () => {
        ended = true;
        waiters.splice(0).forEach((w) => w());
      });
    });
    const until = async (pred: () => boolean, ms = 3000) => {
      const t0 = Date.now();
      while (!pred()) {
        if (Date.now() - t0 > ms) throw new Error(`timeout; events: ${events.map((e) => e.event).join(",")}`);
        await new Promise<void>((r) => {
          waiters.push(r);
          setTimeout(r, 100);
        });
      }
    };
    return { events, until, get status() { return status; }, get ended() { return ended; }, close: () => req.destroy() };
  }

  async function ticket(token = workerToken): Promise<string> {
    const r = await app.inject({ method: "POST", url: "/staff/events/ticket", headers: bearer(token) });
    assert.equal(r.statusCode, 200);
    return r.json().ticket;
  }

  it("rejects bad tickets and refuses an access token used as a ticket", async () => {
    assert.equal((await app.inject({ method: "GET", url: "/staff/events?ticket=" + "x".repeat(40) })).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url: `/staff/events?ticket=${workerToken}` })).statusCode, 401);
  });

  it("sends a full snapshot on connect and a fresh one when an order arrives", async () => {
    const s = openStream(await ticket());
    await s.until(() => s.events.some((e) => e.event === "snapshot"));
    assert.equal(s.status, 200);
    const id = await placeOrder();
    await s.until(() => s.events.filter((e) => e.event === "snapshot").some((e) => (e.data as { orders: { id: string }[] }).orders.some((o) => o.id === id)));
    s.close();
  });

  it("a change while the first snapshot is being built is sent right after it", async () => {
    let s!: ReturnType<typeof openStream>;
    const tk = await ticket();
    await ownerDb.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE menu_items IN ACCESS EXCLUSIVE MODE`; // holds the snapshot's last query
      s = openStream(tk);
      await new Promise((r) => setTimeout(r, 400));
      publish(S.shopId, { type: "order.created", order_id: randomUUID(), short_code: "A1", table_label: "T1" });
    });
    await s.until(() => s.events.filter((e) => e.event === "snapshot").length >= 2);
    s.close();
  });

  it("revoking the device ends its stream immediately", async () => {
    const s = openStream(await ticket());
    await s.until(() => s.events.some((e) => e.event === "snapshot"));
    const list = await app.inject({ method: "GET", url: "/auth/devices", headers: bearer(ownerToken) });
    const id = list.json().devices.find((d: { label: string }) => d.label === "Kitchen").id;
    await app.inject({ method: "POST", url: `/auth/devices/${id}/revoke`, headers: bearer(ownerToken) });
    await s.until(() => s.ended);
    assert.ok(s.events.some((e) => e.event === "revoked"));
  });
});

describe("staff PWA shell", () => {
  it("serves the shell, manifest and service worker with a strict CSP", async () => {
    const page = await app.inject({ method: "GET", url: "/staff/" });
    assert.equal(page.statusCode, 200);
    assert.match(page.headers["content-security-policy"] as string, /script-src 'self'/);
    assert.match(page.body, /manifest\.webmanifest/);
    assert.equal((await app.inject({ method: "GET", url: "/staff" })).statusCode, 301);
    const sw = await app.inject({ method: "GET", url: "/staff/sw.js" });
    assert.match(sw.headers["content-type"] as string, /javascript/);
    const mf = await app.inject({ method: "GET", url: "/staff/manifest.webmanifest" });
    const manifest = JSON.parse(mf.body);
    assert.equal(manifest.scope, "/staff/");
    // Android needs PNG icons to install the board as an app without the browser's bars.
    assert.equal(manifest.display, "standalone");
    for (const icon of [...manifest.icons.map((i: { src: string }) => i.src), "/staff/icon-apple.png"]) {
      const png = await app.inject({ method: "GET", url: icon });
      assert.equal(png.statusCode, 200, icon);
      assert.equal(png.headers["content-type"], "image/png");
    }
  });
});

describe("kitchen ticket layout", () => {
  it("never pushes the quantity off the ticket: every .line padding leaves room for its hanging indent", () => {
    const css = readFileSync(new URL("../public/staff/app.css", import.meta.url), "utf8");
    const rules = [...css.matchAll(/([^{}]*\.line)\{([^{}]*)\}/g)].map((m) => m[2]!);
    const indent = Number(/text-indent:-([\d.]+)em/.exec(rules.join(";"))![1]);
    const paddings = rules.flatMap((r) => [...r.matchAll(/padding(-left)?:([^;]+)/g)].map((p) => p[2]!.trim().split(/\s+/)));
    assert.ok(paddings.length >= 2, "the normal rule and the one for short screens");
    for (const p of paddings) {
      const left = p[3] ?? p[1] ?? p[0]!;
      assert.ok(left.endsWith("em") && parseFloat(left) >= indent, `padding "${p.join(" ")}" leaves no room for the quantity`);
    }
  });
});

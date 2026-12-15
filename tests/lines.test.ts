import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildServer } from "../src/server.js";
import { prisma } from "../src/db/client.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { addItem, addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
let F: Fixture;
let table: { id: string; token: string };
let momo: string; // 100, GST added on top (5%)
let coke: string; // 50, in the drinks section
let owner = "";
let worker = "";
let cid = "";

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const cookieOf = (res: LightMyRequestResponse, name: string) =>
  (res.cookies as { name: string; value: string }[]).find((c) => c.name === name)!.value;

async function order(items: { item_id: string; qty: number }[]) {
  if (!cid) cid = cookieOf(await app.inject({ method: "GET", url: `/m/${F.slug}/t/${table.token}` }), "cid");
  const res = await app.inject({ method: "POST", url: `/m/${F.slug}/t/${table.token}/orders`, cookies: { cid }, payload: { client_ref: randomUUID(), items } });
  assert.equal(res.statusCode, 201, res.body);
  const o = await ownerDb.order.findUniqueOrThrow({ where: { public_id: res.json().public_id }, include: { items: true } });
  const line = (item: string) => o.items.find((i) => i.item_id === item)!.id;
  return { id: o.id, publicId: o.public_id, sessionId: o.session_id, line };
}
const move = async (id: string, from: string, to: string, reason?: string) => {
  const r = await app.inject({ method: "POST", url: `/staff/orders/${id}/transition`, headers: bearer(worker), payload: { action_id: randomUUID(), from, to, reason } });
  assert.equal(r.statusCode, 200, r.body);
};
const remove = (orderId: string, lineId: string, qty: number, token = worker, action_id: string = randomUUID(), reason = "Guest changed mind") =>
  app.inject({ method: "POST", url: `/staff/orders/${orderId}/lines/${lineId}/remove`, headers: bearer(token), payload: { action_id, qty, reason } });
const bill = async (sessionId: string) =>
  (await app.inject({ method: "GET", url: `/staff/sessions/${sessionId}/bill`, headers: bearer(worker) })).json().document;

before(async () => {
  F = await createShop("2468");
  await ownerDb.shop.update({ where: { id: F.shopId }, data: { gst_registered: true, prices_include_gst: false, tin: "TEST-TIN-L", invoice_prefix: "LN" } });
  table = await addTable(F.shopId, "T9");
  momo = await addItem(F.shopId, "Momo", "100.00");
  coke = await addItem(F.shopId, "Coke", "50.00", { category: "Cold drinks" });
  app = await buildServer();
  await app.ready();
  const login = await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: F.ownerEmail, password: F.ownerPassword } });
  owner = login.json().access_token;
  const reg = await app.inject({ method: "POST", url: "/auth/devices", headers: bearer(owner), payload: { label: "Kitchen" } });
  worker = (await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv: cookieOf(reg, "dv") }, payload: { pin: F.pin } })).json().access_token;
});
beforeEach(() => resetRateLimits());
after(async () => {
  await app.close();
  await dropShop(F.shopId);
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("removing items from an order", () => {
  it("takes part of a line off and reprices it, so the bill only charges what is left", async () => {
    const o = await order([{ item_id: momo, qty: 3 }, { item_id: coke, qty: 2 }]);
    const r = await remove(o.id, o.line(coke), 1);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual({ left: r.json().qty_left, status: r.json().order_status }, { left: 1, status: "pending" });

    const line = await ownerDb.orderItem.findUniqueOrThrow({ where: { id: o.line(coke) } });
    assert.equal(line.qty, 1);
    assert.equal(line.removed_qty, 1);
    // GST is added on top here: 50 + 5% = 52.50 for the one Coke left.
    assert.equal(line.line_total.toFixed(2), "52.50");

    await move(o.id, "pending", "preparing");
    await move(o.id, "preparing", "served");
    const b = await bill(o.sessionId);
    assert.equal(b.subtotal, "350.00"); // 3 x 100 + 1 x 50
    const removal = await ownerDb.orderItemRemoval.findFirstOrThrow({ where: { order_item_id: o.line(coke) } });
    assert.equal(removal.value.toFixed(2), "52.50");
    assert.equal(removal.order_status, "pending");
  });

  it("cancels the order when every item is removed, and says why", async () => {
    const o = await order([{ item_id: momo, qty: 1 }]);
    await move(o.id, "pending", "preparing");
    const r = await remove(o.id, o.line(momo), 1, worker, randomUUID(), "Ran out of momo");
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().order_status, "cancelled");
    const ev = await ownerDb.orderEvent.findFirstOrThrow({ where: { order_id: o.id, to_status: "cancelled" } });
    assert.equal(ev.from_status, "preparing");
    assert.match(ev.reason ?? "", /^All items removed: Ran out of momo/);

    const again = await remove(o.id, o.line(momo), 1);
    assert.equal(again.statusCode, 409);
  });

  it("returns the same answer when the tablet retries the same action", async () => {
    const o = await order([{ item_id: momo, qty: 4 }]);
    const action = randomUUID();
    const a = await remove(o.id, o.line(momo), 2, worker, action);
    const b = await remove(o.id, o.line(momo), 2, worker, action);
    assert.equal(a.statusCode, 200);
    assert.equal(b.statusCode, 200);
    assert.equal(b.json().replay, true);
    assert.equal(b.json().qty_left, 2);
    assert.equal((await ownerDb.orderItem.findUniqueOrThrow({ where: { id: o.line(momo) } })).qty, 2);
  });

  it("refuses more than is left, and a reason that is too short", async () => {
    const o = await order([{ item_id: momo, qty: 2 }]);
    assert.equal((await remove(o.id, o.line(momo), 3)).statusCode, 409);
    assert.equal((await remove(o.id, o.line(momo), 1, worker, randomUUID(), "no")).statusCode, 400);
  });

  it("lets only the owner remove food that was already served", async () => {
    const o = await order([{ item_id: momo, qty: 2 }]);
    await move(o.id, "pending", "preparing");
    await move(o.id, "preparing", "served");
    assert.equal((await remove(o.id, o.line(momo), 1)).statusCode, 403);
    const r = await remove(o.id, o.line(momo), 1, owner, randomUUID(), "Cold when served");
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().order_status, "served");
  });

  it("refuses once the bill is paid", async () => {
    const o = await order([{ item_id: momo, qty: 1 }]);
    // Clear everything else on this table so the bill can close.
    const open = await ownerDb.order.findMany({ where: { session_id: o.sessionId, status: { in: ["pending", "preparing"] } } });
    for (const x of open) {
      if (x.status === "pending") await move(x.id, "pending", "preparing");
      await move(x.id, "preparing", "served");
    }
    const c = await app.inject({ method: "POST", url: `/staff/sessions/${o.sessionId}/close`, headers: bearer(worker), payload: { payment_method: "cash" } });
    assert.equal(c.statusCode, 200, c.body);
    const r = await remove(o.id, o.line(momo), 1, owner);
    assert.equal(r.statusCode, 409);
    assert.equal(r.json().error?.code ?? r.json().code, "SESSION_CLOSED");
  });

  it("counts removals after accept on the owner's cancellations report", async () => {
    const fraud = (await app.inject({ method: "GET", url: "/owner/fraud", headers: bearer(owner) })).json();
    const items = fraud.cancellations_after_accept.filter((c: { kind: string }) => c.kind === "items");
    assert.ok(items.some((c: { item: string }) => /Momo/.test(c.item)), JSON.stringify(items));
    const kitchen = fraud.per_staff.find((s: { items_removed_post: number }) => s.items_removed_post > 0);
    assert.ok(kitchen, JSON.stringify(fraud.per_staff));
    // The all-removed auto-cancel is not counted a second time as a whole-order cancel.
    assert.equal(fraud.cancellations_after_accept.filter((c: { kind: string }) => c.kind === "order").length, 0);

    const dash = (await app.inject({ method: "GET", url: "/owner/dashboard", headers: bearer(owner) })).json();
    assert.ok(dash.cancellations.before_accept >= 1);
    assert.ok(dash.cancellations.after_accept >= 2);
  });

  it("marks drinks for the kitchen board", async () => {
    await order([{ item_id: coke, qty: 1 }, { item_id: momo, qty: 1 }]);
    const snap = (await app.inject({ method: "GET", url: "/staff/snapshot", headers: bearer(worker) })).json();
    const lines = snap.orders.flatMap((o: { items: unknown[] }) => o.items) as { name_snapshot: string; drink: boolean }[];
    assert.ok(lines.some((l) => l.name_snapshot === "Coke" && l.drink));
    assert.ok(lines.some((l) => l.name_snapshot === "Momo" && !l.drink));
  });
});

describe("guest cancels their own order", () => {
  const cancel = (publicId: string) => app.inject({ method: "POST", url: `/order/${publicId}/cancel` });

  it("works while the order is still waiting for the kitchen", async () => {
    const o = await order([{ item_id: momo, qty: 1 }]);
    const page = await app.inject({ method: "GET", url: `/order/${o.publicId}` });
    assert.match(page.body, /Yes, cancel order/);
    const r = await cancel(o.publicId);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await ownerDb.order.findUniqueOrThrow({ where: { id: o.id } })).status, "cancelled");
    assert.equal((await cancel(o.publicId)).statusCode, 200); // a second tap is harmless
  });

  it("is refused once the kitchen has accepted it", async () => {
    const o = await order([{ item_id: momo, qty: 1 }]);
    await move(o.id, "pending", "preparing");
    const page = await app.inject({ method: "GET", url: `/order/${o.publicId}` });
    assert.doesNotMatch(page.body, /Yes, cancel order/);
    assert.equal((await cancel(o.publicId)).statusCode, 409);
    assert.equal((await ownerDb.order.findUniqueOrThrow({ where: { id: o.id } })).status, "preparing");
  });

  it("refuses a request from another site", async () => {
    const o = await order([{ item_id: momo, qty: 1 }]);
    const r = await app.inject({ method: "POST", url: `/order/${o.publicId}/cancel`, headers: { origin: "https://evil.example" } });
    assert.equal(r.statusCode, 403);
  });
});

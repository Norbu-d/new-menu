import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildServer } from "../src/server.js";
import { prisma } from "../src/db/client.js";
import { layout, renderEscPos, renderPdf } from "../src/invoices/render.js";
import type { InvoiceDoc } from "../src/invoices/document.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { addItem, addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

/** One bill, several payments (D-39). Every bill here is Nu 1,000 unless it says otherwise. */
let app: FastifyInstance, S: Fixture, O: Fixture, feast: string, n = 0;
let T: { owner: string; worker: string }, other: { owner: string; worker: string };
const cookieOf = (r: LightMyRequestResponse, name: string) => (r.cookies as { name: string; value: string }[]).find((c) => c.name === name)!.value;
const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object, token = T.worker) => app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
const code = (r: LightMyRequestResponse) => r.json().error?.code;

async function tokens(f: Fixture) {
  const owner = (await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: f.ownerEmail, password: f.ownerPassword } })).json().access_token as string;
  const dv = cookieOf(await app.inject({ method: "POST", url: "/auth/devices", headers: { authorization: `Bearer ${owner}` }, payload: { label: "Counter" } }), "dv");
  return { owner, worker: (await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: f.pin } })).json().access_token as string };
}
async function order(table: { token: string }, cid: string) {
  const r = await app.inject({ method: "POST", url: `/m/${S.slug}/t/${table.token}/orders`, cookies: { cid }, payload: { client_ref: randomUUID(), items: [{ item_id: feast, qty: 1 }] } });
  assert.equal(r.statusCode, 201, r.body);
  return ownerDb.order.findUniqueOrThrow({ where: { public_id: r.json().public_id }, include: { items: true } });
}
async function serve(id: string) {
  for (const [from, to] of [["pending", "preparing"], ["preparing", "served"]]) assert.equal((await call("POST", `/staff/orders/${id}/transition`, { action_id: randomUUID(), from, to })).statusCode, 200);
}
async function bill(served = true) {
  const table = await addTable(S.shopId, `P${++n}`);
  const cid = cookieOf(await app.inject({ method: "GET", url: `/m/${S.slug}/t/${table.token}` }), "cid");
  const o = await order(table, cid);
  if (served) await serve(o.id);
  return { id: o.session_id, order: o, table, cid };
}
const pay = (id: string, amount: string, due: string, method = "cash", extra: object = {}, token = T.worker) =>
  call("POST", `/staff/sessions/${id}/payments`, { id: randomUUID(), amount, due, payment_method: method, ...extra }, token);
const takeOff = (id: string, p: string, token = T.worker) => call("POST", `/staff/sessions/${id}/payments/${p}/remove`, {}, token);
const close = (id: string, extra: object = {}) => call("POST", `/staff/sessions/${id}/close`, { payment_method: "cash", ...extra });
const session = (id: string) => ownerDb.tableSession.findUniqueOrThrow({ where: { id }, include: { part_payments: true } });
const day = async () => (await call("GET", "/owner/reconcile", undefined, T.owner)).json();
const diff = (a: string, b: string) => Number(b) - Number(a);

before(async () => {
  [S, O] = [await createShop("1212"), await createShop("3434")];
  feast = await addItem(S.shopId, "Feast", "1000.00");
  app = await buildServer();
  await app.ready();
  [T, other] = [await tokens(S), await tokens(O)];
});
beforeEach(() => resetRateLimits());
after(async () => { await app.close(); await dropShop(S.shopId); await dropShop(O.shopId); await prisma.$disconnect(); await ownerDb.$disconnect(); });

describe("one bill, several payments", () => {
  it("half cash and half online: one receipt, and the owner's cash and bank figures are right", async () => {
    const b = await bill(), was = await day();
    const first = await pay(b.id, "500", "1000.00");
    assert.equal(first.statusCode, 201, first.body);
    assert.deepEqual([first.json().due, first.json().document], ["500.00", null]);
    const last = await pay(b.id, "500", "500.00", "online", { payment_app: "dk" });
    const doc = last.json().document as InvoiceDoc;
    assert.deepEqual(doc.payments, [{ label: "Cash", amount: "500.00" }, { label: "Online (DK Bank)", amount: "500.00" }]);
    const now = await day();
    assert.deepEqual([diff(was.expected.cash, now.expected.cash), diff(was.expected.bank, now.expected.bank), diff(was.billed.total, now.billed.total), now.billed.bills - was.billed.bills], [500, 500, 1000, 1]);
    assert.equal(now.billed.online_apps.find((a: { app: string }) => a.app === "dk").total, "500.00");
    assert.equal(diff(was.served_revenue, now.served_revenue), 0, "served food was counted before it was paid");
    assert.equal((await session(b.id)).status, "paid");
  });
  it("four friends, four ways; the board shows what is left", async () => {
    const b = await bill();
    await pay(b.id, "333", "1000.00"); await pay(b.id, "250.50", "667.00", "online", { payment_app: "mbob" });
    const snap = (await call("GET", "/staff/snapshot")).json().sessions.find((s: { id: string }) => s.id === b.id);
    assert.deepEqual([snap.total_so_far, snap.due, snap.payments.map((p: { label: string }) => p.label)], ["1000.00", "416.50", ["Cash", "Online (mBoB)"]]);
    await pay(b.id, "16.50", "416.50", "other");
    assert.equal((await pay(b.id, "400", "400.00", "online", { payment_app: "tbank" })).json().document.payments.length, 4);
  });
  it("parts paid the same way keep that method on the bill", async () => {
    const b = await bill();
    await pay(b.id, "400", "1000.00"); await pay(b.id, "600", "600.00");
    assert.equal((await session(b.id)).payment_method, "cash");
  });
  it("money taken for a bill still open is in the day's cash, and is not counted twice after it closes", async () => {
    const b = await bill(), was = await day();
    await pay(b.id, "300", "1000.00");
    assert.equal(diff(was.expected.cash, (await day()).expected.cash), 300);
    await pay(b.id, "700", "700.00");
    assert.equal(diff(was.expected.cash, (await day()).expected.cash), 1000);
  });
  it("the same payment sent again counts once, also the last one", async () => {
    const b = await bill(), one = { id: randomUUID(), amount: "600", due: "1000.00", payment_method: "cash" }, two = { ...one, id: randomUUID(), amount: "400", due: "400.00" };
    const send = (x: object) => call("POST", `/staff/sessions/${b.id}/payments`, x);
    assert.deepEqual([(await send(one)).statusCode, (await send(one)).statusCode], [201, 200]);
    assert.deepEqual([(await send(two)).statusCode, (await send(two)).statusCode], [201, 200]);
    assert.equal((await send(two)).json().document.total, "1000.00");
    assert.equal((await session(b.id)).part_payments.length, 2);
  });
  it("two tablets at the same moment: only one payment is taken", async () => {
    const b = await bill();
    const rs = await Promise.all([pay(b.id, "600", "1000.00"), pay(b.id, "600", "1000.00", "online")]);
    assert.deepEqual(rs.map((r) => r.statusCode).sort(), [201, 409]);
    const whole = await close(b.id, { due: "1000.00" }); // a tablet still showing the full amount
    assert.equal(code(whole), "DUE_CHANGED");
  });
  it("refuses too much, zero, bad amounts, food in the kitchen and a closed bill", async () => {
    const b = await bill();
    assert.equal(code(await pay(b.id, "1001", "1000.00")), "TOO_MUCH");
    for (const bad of ["0", "-5", "1.234", "abc", ""]) assert.equal((await pay(b.id, bad, "1000.00")).statusCode, 400, bad);
    const cooking = await bill(false);
    assert.equal(code(await pay(cooking.id, "100", "1000.00")), "ORDERS_IN_PROGRESS");
    await close(b.id);
    assert.equal(code(await pay(b.id, "100", "1000.00")), "ALREADY_CLOSED");
  });
  it("an older board's Paid button takes only the rest", async () => {
    const b = await bill();
    await pay(b.id, "300", "1000.00", "online", { payment_app: "mbob" });
    assert.deepEqual((await close(b.id)).json().document.payments.map((p: { amount: string }) => p.amount), ["300.00", "700.00"]);
  });
});

describe("when something changes in between", () => {
  it("a payment can be taken off while the bill is open, and stays on record", async () => {
    const b = await bill();
    const p = (await pay(b.id, "400", "1000.00")).json().payments[0].id;
    assert.deepEqual([(await takeOff(b.id, p)).statusCode, (await takeOff(b.id, p)).statusCode], [200, 200]);
    const row = await ownerDb.billPayment.findUniqueOrThrow({ where: { id: p } });
    assert.ok(row.removed_at && row.removed_by);
    const doc = (await close(b.id, { due: "1000.00" })).json().document;
    assert.deepEqual([doc.payment_method, doc.payments], ["cash", undefined]);
    assert.equal(code(await takeOff(b.id, p)), "ALREADY_CLOSED");
  });
  it("a new round after a part payment adds to what is left", async () => {
    const b = await bill();
    await pay(b.id, "400", "1000.00");
    const o = await order(b.table, b.cid);
    assert.equal(o.session_id, b.id);
    await serve(o.id);
    assert.equal((await pay(b.id, "1600", "1600.00")).json().document.total, "2000.00");
  });
  it("a dish taken off after payment: too much paid blocks closing until it is put right", async () => {
    const b = await bill(), o = await order(b.table, b.cid);
    await serve(o.id);
    const p = (await pay(b.id, "1500", "2000.00")).json().payments[0].id;
    assert.equal((await call("POST", `/staff/orders/${o.id}/lines/${o.items[0]!.id}/remove`, { action_id: randomUUID(), qty: 1, reason: "not eaten" }, T.owner)).statusCode, 200);
    assert.equal(code(await close(b.id)), "OVERPAID");
    await takeOff(b.id, p);
    assert.equal((await close(b.id)).json().document.total, "1000.00");
  });
  it("a bill that comes to exactly what was paid closes without another payment", async () => {
    const b = await bill(), o = await order(b.table, b.cid);
    await serve(o.id);
    await pay(b.id, "1000", "2000.00", "online", { payment_app: "mbob" });
    await call("POST", `/staff/orders/${o.id}/lines/${o.items[0]!.id}/remove`, { action_id: randomUUID(), qty: 1, reason: "not eaten" }, T.owner);
    assert.deepEqual((await close(b.id, { due: "0.00" })).json().document.payments, [{ label: "Online (mBoB)", amount: "1000.00" }]);
  });
  it("a bill that holds money cannot be voided or emptied", async () => {
    const b = await bill(), first = await bill();
    await pay(b.id, "100", "1000.00");
    await call("POST", `/staff/orders/${b.order.id}/lines/${b.order.items[0]!.id}/remove`, { action_id: randomUUID(), qty: 1, reason: "not eaten" }, T.owner);
    assert.equal(code(await call("POST", `/staff/sessions/${b.id}/void`, {})), "HAS_PAYMENTS");
    await pay(first.id, "100", "1000.00");
    await call("POST", `/staff/sessions/${first.id}/guests`, { left: true });
    const next = await order(first.table, cookieOf(await app.inject({ method: "GET", url: `/m/${S.slug}/t/${first.table.token}` }), "cid"));
    assert.equal(code(await call("POST", `/staff/orders/${first.order.id}/move`, { from_session_id: first.id, to: next.session_id })), "HAS_PAYMENTS");
  });
  it("another restaurant cannot see, add or take off payments", async () => {
    const b = await bill(), p = (await pay(b.id, "100", "1000.00")).json().payments[0].id;
    assert.equal((await pay(b.id, "100", "900.00", "cash", {}, other.worker)).statusCode, 404);
    assert.equal((await takeOff(b.id, p, other.worker)).statusCode, 404);
    assert.equal((await app.inject({ method: "POST", url: `/staff/sessions/${b.id}/payments`, payload: {} })).statusCode, 401);
  });
});

describe("on paper", () => {
  it("lists every payment; before the last one it says what is left", async () => {
    const b = await bill();
    await pay(b.id, "500", "1000.00");
    const text = async (cols: number) => layout((await call("GET", `/staff/sessions/${b.id}/bill`)).json().document, cols).map((l) => l.text);
    for (const cols of [48, 36]) {
      const t = await text(cols);
      assert.ok(t.includes("Paid so far:") && t.some((l) => /^LEFT TO PAY \(Nu\) +500\.00$/.test(l)), t.join("\n"));
    }
    await pay(b.id, "500", "500.00", "online", { payment_app: "dpnb" });
    for (const cols of [48, 36]) {
      const t = await text(cols);
      assert.ok(t.includes("Paid by:") && t.some((l) => /^ {2}Cash +500\.00$/.test(l)) && t.some((l) => /^ {2}Online \(Druk PNB\) +500\.00$/.test(l)), t.join("\n"));
      assert.ok(t.every((l) => l.length <= cols));
    }
    const doc = (await call("GET", `/staff/sessions/${b.id}/bill`)).json().document;
    assert.ok(renderPdf(doc).length > 500 && renderEscPos(doc).includes("Druk PNB"));
  });
  it("a credit note reverses the whole bill", async () => {
    const b = await bill();
    await pay(b.id, "500", "1000.00"); await pay(b.id, "500", "500.00", "online");
    const r = await call("POST", `/owner/sessions/${b.id}/credit-note`, { reason: "food returned" }, T.owner);
    assert.deepEqual([r.statusCode, r.json().document.total], [201, "1000.00"]);
  });
});

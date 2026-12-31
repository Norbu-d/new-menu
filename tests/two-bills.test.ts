import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildServer } from "../src/server.js";
import { prisma } from "../src/db/client.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

/** Two groups at one table, one after the other (D-37). A is the first group, B the next. */
let app: FastifyInstance, S: Fixture, O: Fixture, worker: string, other: string;
let table: { id: string; token: string; label: string };
let n = 0;
const cookieOf = (r: LightMyRequestResponse, name: string) => (r.cookies as { name: string; value: string }[]).find((c) => c.name === name)!.value;
const page = (cid?: string) => app.inject({ method: "GET", url: `/m/${S.slug}/t/${table.token}`, cookies: cid ? { cid } : {} });
const phone = async () => cookieOf(await page(), "cid");
const send = (cid: string, party?: string, ref: string = randomUUID()) =>
  app.inject({ method: "POST", url: `/m/${S.slug}/t/${table.token}/orders`, cookies: { cid }, payload: { client_ref: ref, items: [{ item_id: S.itemId, qty: 1 }], ...(party ? { party } : {}) } });
async function order(cid: string, party?: string) {
  const r = await send(cid, party);
  assert.equal(r.statusCode, 201, r.body);
  const o = await ownerDb.order.findUniqueOrThrow({ where: { public_id: r.json().public_id } });
  return { id: o.id, bill: o.session_id };
}
const post = (url: string, payload: object, token = worker) => app.inject({ method: "POST", url, headers: { authorization: `Bearer ${token}` }, payload });
async function serve(id: string) {
  for (const [from, to] of [["pending", "preparing"], ["preparing", "served"]]) assert.equal((await post(`/staff/orders/${id}/transition`, { action_id: randomUUID(), from, to })).statusCode, 200);
}
const left = (bill: string, v = true, token = worker) => post(`/staff/sessions/${bill}/guests`, { left: v }, token);
const move = (id: string, from: string, to: string, token = worker) => post(`/staff/orders/${id}/move`, { from_session_id: from, to }, token);
const close = (bill: string) => post(`/staff/sessions/${bill}/close`, { payment_method: "cash" });
const bill = (id: string) => ownerDb.tableSession.findUniqueOrThrow({ where: { id }, include: { orders: true } });
const code = (r: LightMyRequestResponse) => r.json().error.code;
const options = (r: LightMyRequestResponse) => { assert.equal(r.statusCode, 409, r.body); assert.equal(code(r), "WHOSE_BILL"); return r.json().error.options; };

async function tokenOf(f: Fixture) {
  const owner = (await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: f.ownerEmail, password: f.ownerPassword } })).json().access_token;
  const dv = cookieOf(await app.inject({ method: "POST", url: "/auth/devices", headers: { authorization: `Bearer ${owner}` }, payload: { label: "Counter" } }), "dv");
  return (await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv }, payload: { pin: f.pin } })).json().access_token as string;
}
before(async () => {
  [S, O] = [await createShop("1212"), await createShop("3434")];
  app = await buildServer();
  await app.ready();
  [worker, other] = [await tokenOf(S), await tokenOf(O)];
});
beforeEach(async () => { resetRateLimits(); table = await addTable(S.shopId, `T${++n}`); });
after(async () => { await app.close(); await dropShop(S.shopId); await dropShop(O.shopId); await prisma.$disconnect(); await ownerDb.$disconnect(); });

describe("the question on a new phone", () => {
  it("asks only a phone that is new to an unpaid bill, and places nothing until it answers", async () => {
    const [A, B] = [await phone(), await phone()];
    const a = await order(A);
    assert.equal((await order(A)).bill, a.bill, "the same phone just adds");
    assert.deepEqual(options(await send(B)), ["join", "new"]);
    assert.equal(await ownerDb.order.count({ where: { table_id: table.id } }), 2);
  });
  it("a friend joins the same bill and is not asked again", async () => {
    const [A, B] = [await phone(), await phone()];
    const a = await order(A);
    assert.equal((await order(B, "join")).bill, a.bill);
    assert.equal((await order(B)).bill, a.bill);
  });
  it("a new guest gets a new bill; both are paid separately with the right totals", async () => {
    const [A, B] = [await phone(), await phone()];
    const a = await order(A); await order(A).then((o) => serve(o.id)); await serve(a.id);
    const b = await order(B, "new");
    assert.notEqual(b.bill, a.bill);
    assert.ok((await bill(a.bill)).set_aside_at);
    const paid = await close(a.bill); // B's food is still in the kitchen
    assert.equal(paid.statusCode, 200, paid.body);
    assert.equal(paid.json().document.total, "360.00");
    await serve(b.id);
    assert.equal((await close(b.bill)).json().document.total, "180.00");
  });
  it("the same order sent again after a lost reply makes no second order or bill", async () => {
    const [A, B, ref] = [await phone(), await phone(), randomUUID()];
    await order(A);
    const first = await send(B, "new", ref), again = await send(B, "new", ref), plain = await send(B, undefined, ref);
    assert.deepEqual([first.statusCode, again.statusCode, plain.statusCode], [201, 200, 200]);
    assert.equal(await ownerDb.tableSession.count({ where: { table_id: table.id } }), 2);
  });
  it("nobody is asked once the bill is paid, or when all of it was cancelled", async () => {
    const [A, B, C] = [await phone(), await phone(), await phone()];
    const a = await order(A); await serve(a.id); await close(a.bill);
    const b = await order(B);
    assert.notEqual(b.bill, a.bill);
    await post(`/staff/orders/${b.id}/transition`, { action_id: randomUUID(), from: "pending", to: "cancelled", reason: "wrong table" });
    assert.equal((await order(C)).bill, b.bill);
  });
  it("an answer that arrives after the bill was paid opens a new one", async () => {
    const [A, B] = [await phone(), await phone()];
    const a = await order(A); await serve(a.id);
    options(await send(B)); await close(a.bill);
    assert.notEqual((await order(B, "join")).bill, a.bill);
  });
  it("two new phones at the same moment: one open current bill at most", async () => {
    const [A, B, C] = [await phone(), await phone(), await phone()];
    await order(A);
    const rs = await Promise.all([send(B, "new"), send(C, "new")]);
    assert.deepEqual(rs.map((r) => r.statusCode), [201, 201]);
    assert.equal(await ownerDb.tableSession.count({ where: { table_id: table.id, status: "open", set_aside_at: null } }), 1);
  });
  it("each phone sees its own bill on the menu", async () => {
    const [A, B] = [await phone(), await phone()];
    await order(A); await order(A); await order(B, "new");
    assert.match((await page(A)).body, /Orders <span class="on">#[A-Z]\d+, #[A-Z]\d+<\/span>/);
    assert.match((await page(B)).body, /Order <span class="on">#[A-Z]\d+<\/span> ·/);
  });
});

describe("guests left the table", () => {
  it("the next order starts a new bill without a question, and the old one can still be paid", async () => {
    const [A, B] = [await phone(), await phone()];
    const a = await order(A); await serve(a.id);
    assert.equal((await left(a.bill)).statusCode, 200);
    assert.equal((await left(a.bill)).statusCode, 200, "a second tap is harmless");
    assert.notEqual((await order(B)).bill, a.bill);
    const snap = (await app.inject({ method: "GET", url: "/staff/snapshot", headers: { authorization: `Bearer ${worker}` } })).json();
    const here = snap.sessions.filter((s: { table_id: string }) => s.table_id === table.id);
    assert.deepEqual(here.map((s: { set_aside: boolean }) => s.set_aside), [true, false]);
    assert.equal((await close(a.bill)).statusCode, 200);
  });
  it("is refused while food is in the kitchen, and on a paid bill", async () => {
    const a = await order(await phone());
    assert.equal(code(await left(a.bill)), "ORDERS_IN_PROGRESS");
    await serve(a.id); await close(a.bill);
    assert.equal(code(await left(a.bill)), "SESSION_CLOSED");
  });
  it("can be taken back until new guests have a bill", async () => {
    const [A, B] = [await phone(), await phone()];
    const a = await order(A); await serve(a.id);
    await left(a.bill); assert.equal((await left(a.bill, false)).statusCode, 200);
    assert.equal((await order(A)).bill, a.bill);
    const b = await order(B, "new");
    assert.equal(code(await left(a.bill, false)), "TABLE_IN_USE");
    assert.notEqual(b.bill, a.bill);
  });
  it("a guest who left and orders again is asked about their own unpaid bill", async () => {
    const A = await phone(), a = await order(A); await serve(a.id); await left(a.bill);
    assert.deepEqual(options(await send(A)), ["own", "new"]);
    assert.equal((await order(A, "own")).bill, a.bill);
    assert.notEqual((await order(A, "new")).bill, a.bill);
  });
});

describe("move to new bill", () => {
  it("B's order leaves A's bill, A can pay at once, and B's phone stays on the new bill", async () => {
    const [A, B] = [await phone(), await phone()];
    const a = await order(A); await serve(a.id);
    const b = await order(B, "join"); // staff forgot, and B tapped the wrong answer
    assert.equal((await close(a.bill)).statusCode, 409);
    const r = await move(b.id, a.bill, "new");
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await close(a.bill)).json().document.total, "180.00");
    assert.equal((await order(B)).bill, r.json().session_id);
  });
  it("two orders moved one after the other land on one new bill", async () => {
    const [A, B] = [await phone(), await phone()];
    const a = await order(A), b1 = await order(B, "join"), b2 = await order(B);
    const [x, y] = [await move(b1.id, a.bill, "new"), await move(b2.id, a.bill, "new")];
    assert.equal(x.json().session_id, y.json().session_id);
    assert.equal(code(await move(b1.id, a.bill, "new")), "STALE", "a repeated tap does nothing");
  });
  it("a wrong 'new guest' is put back: one bill again, the empty one is closed", async () => {
    const [A, B] = [await phone(), await phone()];
    const a = await order(A), b = await order(B, "new");
    assert.equal((await move(b.id, b.bill, a.bill)).statusCode, 200);
    const [old, empty] = [await bill(a.bill), await bill(b.bill)];
    assert.deepEqual([old.set_aside_at, old.orders.length, empty.status], [null, 2, "void"]);
    assert.equal((await order(B)).bill, a.bill);
  });
  it("is refused for the only order, a paid bill, another table's bill and another restaurant", async () => {
    const A = await phone(), a = await order(A);
    assert.equal(code(await move(a.id, a.bill, "new")), "ONLY_ORDER");
    assert.equal((await move(a.id, a.bill, "new", other)).statusCode, 404);
    assert.equal((await left(a.bill, true, other)).statusCode, 404);
    const mine = table; table = await addTable(S.shopId, `X${n}`);
    const x = await order(await phone()); table = mine;
    assert.equal(code(await move(a.id, a.bill, x.bill)), "SESSION_CLOSED");
    await serve(a.id); await close(a.bill);
    assert.equal(code(await move(a.id, a.bill, "new")), "SESSION_CLOSED");
  });
  it("paying and moving at the same moment never bills an order twice or loses it", async () => {
    for (let i = 0; i < 6; i++) {
      table = await addTable(S.shopId, `R${++n}`); resetRateLimits();
      const [A, B] = [await phone(), await phone()];
      const a = await order(A), b = await order(B, "join"); await serve(a.id); await serve(b.id);
      const [paid, moved] = await Promise.all([close(a.bill), move(b.id, a.bill, "new")]);
      assert.equal(paid.statusCode, 200, paid.body);
      assert.equal(paid.json().document.total, moved.statusCode === 200 ? "180.00" : "360.00");
      assert.equal((await bill(a.bill)).orders.length, moved.statusCode === 200 ? 1 : 2);
    }
  });
});

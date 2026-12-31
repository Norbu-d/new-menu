import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildServer } from "../src/server.js";
import { prisma } from "../src/db/client.js";
import { withTenant } from "../src/db/tenant.js";
import { computeBill } from "../src/billing/compute.js";
import { nextSerial } from "../src/invoices/serial.js";
import type { InvoiceDoc } from "../src/invoices/document.js";
import { COLS, layout } from "../src/invoices/render.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { D } from "../src/lib/money.js";
import { addItem, addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
let G: Fixture; // GST-registered
let N: Fixture; // not registered
const tok: Record<string, { owner: string; worker: string; cid: string }> = {};
let rice: string;

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const cookieOf = (res: LightMyRequestResponse, name: string) =>
  (res.cookies as { name: string; value: string }[]).find((c) => c.name === name)!.value;

async function tokensFor(f: Fixture) {
  const login = await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: f.ownerEmail, password: f.ownerPassword } });
  const owner = login.json().access_token;
  const reg = await app.inject({ method: "POST", url: "/auth/devices", headers: bearer(owner), payload: { label: "Counter" } });
  const pin = await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv: cookieOf(reg, "dv") }, payload: { pin: f.pin } });
  tok[f.shopId] = { owner, worker: pin.json().access_token, cid: "" };
}

/** Customer orders via the real endpoint; returns order + session ids. */
async function order(f: Fixture, tableToken: string, items: { item_id: string; qty: number }[]) {
  const t = tok[f.shopId]!;
  if (!t.cid) t.cid = cookieOf(await app.inject({ method: "GET", url: `/m/${f.slug}/t/${tableToken}` }), "cid");
  const res = await app.inject({ method: "POST", url: `/m/${f.slug}/t/${tableToken}/orders`, cookies: { cid: t.cid }, payload: { client_ref: randomUUID(), items } });
  assert.equal(res.statusCode, 201, res.body);
  const o = await ownerDb.order.findUniqueOrThrow({ where: { public_id: res.json().public_id } });
  return { orderId: o.id, sessionId: o.session_id };
}
async function move(f: Fixture, orderId: string, from: string, to: string, reason?: string) {
  const r = await app.inject({ method: "POST", url: `/staff/orders/${orderId}/transition`, headers: bearer(tok[f.shopId]!.worker), payload: { action_id: randomUUID(), from, to, reason } });
  assert.equal(r.statusCode, 200, r.body);
}
const serve = async (f: Fixture, id: string) => {
  await move(f, id, "pending", "preparing");
  await move(f, id, "preparing", "served");
};
const close = (f: Fixture, sessionId: string, method = "cash", token = tok[f.shopId]!.worker, extra: Record<string, string> = {}) =>
  app.inject({ method: "POST", url: `/staff/sessions/${sessionId}/close`, headers: bearer(token), payload: { payment_method: method, ...extra } });

before(async () => {
  G = await createShop("1212");
  N = await createShop("3434");
  await ownerDb.shop.update({ where: { id: G.shopId }, data: { gst_registered: true, prices_include_gst: true, tin: "TEST-TIN-1", invoice_prefix: "DK" } });
  rice = await addItem(G.shopId, "Red Rice", "60.00", { is_exempt: true });
  app = await buildServer();
  await app.ready();
  await tokensFor(G);
  await tokensFor(N);
});
beforeEach(() => resetRateLimits());
after(async () => {
  await app.close();
  await dropShop(G.shopId);
  await dropShop(N.shopId);
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("bill arithmetic", () => {
  it("prices incl. GST: net + GST + rounding = total, exempt shown separately", () => {
    const shop = { gst_registered: true, prices_include_gst: true, gst_rate: D(5), service_charge_rate: D(0) };
    const b = computeBill(
      [
        { name_snapshot: "Ema Datshi", price_snapshot: D(180), gst_rate_snapshot: D(5), gst_amount: D("17.14"), qty: 2 },
        { name_snapshot: "Red Rice", price_snapshot: D(60), gst_rate_snapshot: D(0), gst_amount: D(0), qty: 1 },
      ],
      shop,
    );
    assert.deepEqual(
      [b.taxable_net, b.exempt_net, b.subtotal, b.gst_total, b.rounding, b.total].map((d) => d.toFixed(2)),
      ["342.86", "60.00", "402.86", "17.14", "0.00", "420.00"],
    );
    assert.equal(b.lines.find((l) => l.name === "Red Rice")!.exempt, true);
  });

  it("prices excl. GST with 10% service charge: GST on the service charge, rounded to the Ngultrum", () => {
    const shop = { gst_registered: true, prices_include_gst: false, gst_rate: D(5), service_charge_rate: D(10) };
    const b = computeBill([{ name_snapshot: "Ema Datshi", price_snapshot: D(180), gst_rate_snapshot: D(5), gst_amount: D(9), qty: 1 }], shop);
    assert.deepEqual(
      [b.subtotal, b.service_charge, b.service_charge_gst, b.gst_total, b.rounding, b.total].map((d) => d.toFixed(2)),
      ["180.00", "18.00", "0.90", "9.90", "0.10", "208.00"],
    );
    assert.ok(b.subtotal.add(b.service_charge).add(b.gst_total).add(b.rounding).eq(b.total));
  });

  it("merges the same dish across rounds into one line", () => {
    const shop = { gst_registered: false, prices_include_gst: true, gst_rate: D(5), service_charge_rate: D(0) };
    const l = { name_snapshot: "Veg Momo", price_snapshot: D(120), gst_rate_snapshot: D(0), gst_amount: D(0), qty: 1 };
    const b = computeBill([l, { ...l, qty: 2 }], shop);
    assert.equal(b.lines.length, 1);
    assert.equal(b.lines[0]!.qty, 3);
    assert.equal(b.lines[0]!.exempt, false, "an unregistered shop has no 'exempt' lines, just no tax");
  });
});

describe("order numbers on the bill", () => {
  it("prints each order's number, not cancelled ones, before and after payment, and on bills issued earlier", async () => {
    const t = await addTable(N.shopId, "NUM");
    const code = async (id: string) => (await ownerDb.order.findUniqueOrThrow({ where: { id } })).short_code;
    const line = [{ item_id: N.itemId, qty: 1 }];
    const a = await order(N, t.token, line);
    const gone = await order(N, t.token, line);
    const b = await order(N, t.token, line);
    await serve(N, a.orderId);
    await serve(N, b.orderId);
    await move(N, gone.orderId, "pending", "cancelled", "Duplicate order");
    const want = [await code(a.orderId), await code(b.orderId)];
    const get = (suffix = "") => app.inject({ method: "GET", url: `/staff/sessions/${a.sessionId}/bill${suffix}`, headers: bearer(tok[N.shopId]!.worker) });
    const printed = `Orders: #${want[0]}, #${want[1]}`;

    const before = (await get()).json().document;
    assert.deepEqual(before.orders, want);
    assert.ok((await get(".escpos")).rawPayload.toString("latin1").includes(printed));
    assert.ok((await get(".pdf")).rawPayload.toString("latin1").includes(printed));

    const paid = (await close(N, a.sessionId)).json().document;
    assert.deepEqual([paid.orders, paid.total], [want, before.total]);

    // A bill issued before this existed has no numbers stored: the reprint adds them, the stored bill stays as it was.
    const { orders: _, ...old } = paid;
    await ownerDb.tableSession.update({ where: { id: a.sessionId }, data: { bill_snapshot: old } });
    assert.deepEqual((await get()).json().document, { ...old, orders: want });
    assert.deepEqual((await ownerDb.tableSession.findUniqueOrThrow({ where: { id: a.sessionId } })).bill_snapshot, old);
  });

  it("wraps a long list to the receipt's width without splitting a number", () => {
    const codes = Array.from({ length: 30 }, (_, i) => `A${i + 95}`);
    const base = { kind: "bill", number: null, issued_at: new Date().toISOString(), table: "T1", lines: [], shop: { name: "S", tin: null, registered: false, prices_include_gst: true, gst_rate: "5", service_charge_rate: "0" }, taxable_net: "0", exempt_net: "0", subtotal: "0", service_charge: "0", service_charge_gst: "0", gst_total: "0", rounding: "0", total: "0", payment_method: null } as InvoiceDoc;
    const text = layout({ ...base, orders: codes }).map((l) => l.text);
    assert.ok(text.every((t) => t.length <= COLS), "nothing is wider than the paper");
    assert.deepEqual(text.join(" ").match(/#A\d+/g), codes.map((c) => `#${c}`));
    assert.ok(layout({ ...base, orders: ["A8"] }).some((l) => l.text === "Order: #A8"));
  });
});

describe("closing a GST-registered table", () => {
  let table: { id: string; token: string };
  let sessionId: string;

  it("prints a proforma before payment that is explicitly not a tax invoice", async () => {
    table = await addTable(G.shopId, "T1");
    const a = await order(G, table.token, [{ item_id: G.itemId, qty: 2 }, { item_id: rice, qty: 1 }]);
    sessionId = a.sessionId;
    await serve(G, a.orderId);
    await order(G, table.token, [{ item_id: G.itemId, qty: 1 }]); // still pending
    const res = await app.inject({ method: "GET", url: `/staff/sessions/${sessionId}/bill`, headers: bearer(tok[G.shopId]!.worker) });
    const doc = res.json().document;
    assert.equal(doc.kind, "proforma");
    assert.equal(doc.number, null);
    assert.equal(doc.in_kitchen, 1);
    assert.equal(doc.orders.length, 1, "the order still in the kitchen is not on this bill, so its number is not either");
    assert.equal(doc.total, "420.00", "only served lines are billed");
    const pdf = await app.inject({ method: "GET", url: `/staff/sessions/${sessionId}/bill.pdf`, headers: bearer(tok[G.shopId]!.worker) });
    assert.equal(pdf.headers["content-type"], "application/pdf");
    assert.ok(pdf.rawPayload.subarray(0, 5).toString() === "%PDF-");
    assert.match(pdf.rawPayload.toString("latin1"), /PROFORMA - NOT A TAX INVOICE/);
  });

  it("refuses an unknown bank app", async () => {
    const r = await close(G, sessionId, "online", undefined, { payment_app: "paypal" });
    assert.equal(r.statusCode, 400);
  });

  it("refuses to close while an order is still in the kitchen", async () => {
    const r = await close(G, sessionId);
    assert.equal(r.statusCode, 409);
    assert.equal(r.json().error.code, "ORDERS_IN_PROGRESS");
  });

  it("issues a TAX INVOICE with the next serial, TIN, GST line and frozen snapshot", async () => {
    const pending = await ownerDb.order.findFirstOrThrow({ where: { session_id: sessionId, status: "pending" } });
    await move(G, pending.id, "pending", "cancelled", "customer left");
    // A tablet still running the older board sends "mbob": it is stored as online via the mBoB app.
    const r = await close(G, sessionId, "mbob");
    assert.equal(r.statusCode, 200, r.body);
    const doc = r.json().document;
    assert.equal(doc.kind, "tax_invoice");
    assert.equal(doc.number, "DK-000001");
    assert.deepEqual([doc.taxable_net, doc.exempt_net, doc.gst_total, doc.total], ["342.86", "60.00", "17.14", "420.00"]);

    const s = await ownerDb.tableSession.findUniqueOrThrow({ where: { id: sessionId } });
    assert.equal(s.status, "paid");
    assert.equal(s.payment_method, "online");
    assert.equal(s.payment_app, "mbob");
    assert.equal(s.invoice_serial, 1);
    assert.ok(s.paid_at && s.closed_by && s.bill_snapshot);
    assert.ok(s.subtotal.add(s.service_charge).add(s.gst_total).add(s.rounding).eq(s.total));

    const pdf = await app.inject({ method: "GET", url: `/staff/sessions/${sessionId}/bill.pdf`, headers: bearer(tok[G.shopId]!.worker) });
    const text = pdf.rawPayload.toString("latin1");
    for (const want of ["TAX INVOICE", "DK-000001", "TIN: TEST-TIN-1", "GST 5%", "Exempt supplies", "Paid by: Online \\(mBoB\\)"]) assert.ok(text.includes(want), want);

    const esc = await app.inject({ method: "GET", url: `/staff/sessions/${sessionId}/bill.escpos`, headers: bearer(tok[G.shopId]!.worker) });
    const bytes = esc.rawPayload;
    assert.deepEqual([...bytes.subarray(0, 2)], [0x1b, 0x40], "ESC @ init");
    assert.deepEqual([...bytes.subarray(-4)], [0x1d, 0x56, 0x42, 0x00], "cut");
    assert.ok(bytes.toString("latin1").includes("TAX INVOICE"));
  });

  it("cannot be closed twice", async () => {
    assert.equal((await close(G, sessionId)).json().error.code, "ALREADY_CLOSED");
  });

  it("a paid table's next order opens a fresh session (reopen guard)", async () => {
    const b = await order(G, table.token, [{ item_id: G.itemId, qty: 1 }]);
    assert.notEqual(b.sessionId, sessionId);
    assert.equal((await ownerDb.tableSession.findUniqueOrThrow({ where: { id: b.sessionId } })).status, "open");
  });

  it("a reprint matches the original even after shop settings change", async () => {
    await ownerDb.shop.update({ where: { id: G.shopId }, data: { service_charge_rate: "10.00", prices_include_gst: false } });
    const doc = (await app.inject({ method: "GET", url: `/staff/sessions/${sessionId}/bill`, headers: bearer(tok[G.shopId]!.worker) })).json().document;
    await ownerDb.shop.update({ where: { id: G.shopId }, data: { service_charge_rate: "0.00", prices_include_gst: true } });
    assert.equal(doc.total, "420.00");
    assert.equal(doc.service_charge, "0.00");
  });

  it("serials stay gapless and unique under concurrent closes", async () => {
    const sessions: string[] = [];
    for (let i = 0; i < 5; i++) {
      const t = await addTable(G.shopId, `C${i}`);
      const o = await order(G, t.token, [{ item_id: G.itemId, qty: 1 }]);
      await serve(G, o.orderId);
      sessions.push(o.sessionId);
    }
    const results = await Promise.all(sessions.map((s) => close(G, s)));
    assert.ok(results.every((r) => r.statusCode === 200));
    const serials = (await ownerDb.tableSession.findMany({ where: { shop_id: G.shopId, invoice_serial: { not: null } }, select: { invoice_serial: true } }))
      .map((s) => s.invoice_serial!)
      .sort((a, b) => a - b);
    assert.deepEqual(serials, [1, 2, 3, 4, 5, 6]);
  });

  it("a rolled-back close does not consume a serial", async () => {
    const before = await ownerDb.invoiceCounter.findUniqueOrThrow({ where: { shop_id: G.shopId } });
    await assert.rejects(
      withTenant(G.shopId, async (tx) => {
        await nextSerial(tx, G.shopId, "invoice");
        throw new Error("printer on fire");
      }),
    );
    const afterRow = await ownerDb.invoiceCounter.findUniqueOrThrow({ where: { shop_id: G.shopId } });
    assert.equal(afterRow.next_serial, before.next_serial);
  });

  it("a GST-registered shop without a TIN cannot issue tax invoices", async () => {
    const t = await addTable(G.shopId, "NT");
    const o = await order(G, t.token, [{ item_id: G.itemId, qty: 1 }]);
    await serve(G, o.orderId);
    await ownerDb.shop.update({ where: { id: G.shopId }, data: { tin: null } });
    const r = await close(G, o.sessionId);
    await ownerDb.shop.update({ where: { id: G.shopId }, data: { tin: "TEST-TIN-1" } });
    assert.equal(r.json().error.code, "TIN_MISSING");
  });

  it("other shops cannot read this shop's bills", async () => {
    const r = await app.inject({ method: "GET", url: `/staff/sessions/${sessionId}/bill`, headers: bearer(tok[N.shopId]!.worker) });
    assert.equal(r.statusCode, 404);
  });

  describe("credit notes", () => {
    it("are owner-only", async () => {
      const r = await app.inject({ method: "POST", url: `/owner/sessions/${sessionId}/credit-note`, headers: bearer(tok[G.shopId]!.worker), payload: { reason: "wrong table billed" } });
      assert.equal(r.statusCode, 403);
    });

    it("reverse an issued invoice with their own serial and never touch the invoice serial", async () => {
      const before = await ownerDb.invoiceCounter.findUniqueOrThrow({ where: { shop_id: G.shopId } });
      const r = await app.inject({ method: "POST", url: `/owner/sessions/${sessionId}/credit-note`, headers: bearer(tok[G.shopId]!.owner), payload: { reason: "wrong table billed" } });
      assert.equal(r.statusCode, 201, r.body);
      const doc = r.json().document;
      assert.equal(doc.kind, "credit_note");
      assert.equal(doc.number, "DK-CN-000001");
      assert.equal(doc.credit.original_number, "DK-000001");
      assert.equal(doc.total, "420.00");
      const afterRow = await ownerDb.invoiceCounter.findUniqueOrThrow({ where: { shop_id: G.shopId } });
      assert.equal(afterRow.next_serial, before.next_serial);
      const s = await ownerDb.tableSession.findUniqueOrThrow({ where: { id: sessionId } });
      assert.equal(s.invoice_serial, 1, "the original serial is kept");
      const pdf = await app.inject({ method: "GET", url: `/owner/sessions/${sessionId}/credit-note.pdf`, headers: bearer(tok[G.shopId]!.owner) });
      assert.match(pdf.rawPayload.toString("latin1"), /CREDIT NOTE/);
    });

    it("can only be issued once per bill", async () => {
      const r = await app.inject({ method: "POST", url: `/owner/sessions/${sessionId}/credit-note`, headers: bearer(tok[G.shopId]!.owner), payload: { reason: "again" } });
      assert.equal(r.json().error.code, "ALREADY_CREDITED");
    });

    it("are append-only for the app role", async () => {
      await assert.rejects(withTenant(G.shopId, (tx) => tx.$executeRaw`DELETE FROM credit_notes`), /permission denied/i);
      await assert.rejects(withTenant(G.shopId, (tx) => tx.$executeRaw`UPDATE credit_notes SET total = 0`), /permission denied/i);
    });
  });
});

describe("non-registered shop", () => {
  it("gets a plain BILL: no tax line, no TAX INVOICE wording, no serial consumed", async () => {
    const t = await addTable(N.shopId, "T1");
    const o = await order(N, t.token, [{ item_id: N.itemId, qty: 2 }]);
    await serve(N, o.orderId);
    const r = await close(N, o.sessionId, "cash");
    const doc = r.json().document;
    assert.equal(doc.kind, "bill");
    assert.equal(doc.number, null);
    assert.equal(doc.gst_total, "0.00");
    assert.equal(doc.total, "360.00");
    const s = await ownerDb.tableSession.findUniqueOrThrow({ where: { id: o.sessionId } });
    assert.equal(s.invoice_serial, null);
    assert.equal(await ownerDb.invoiceCounter.count({ where: { shop_id: N.shopId } }), 0);
    const pdf = (await app.inject({ method: "GET", url: `/staff/sessions/${o.sessionId}/bill.pdf`, headers: bearer(tok[N.shopId]!.worker) })).rawPayload.toString("latin1");
    assert.doesNotMatch(pdf, /TAX INVOICE|GST/);
    assert.match(pdf, /\(BILL\)/);
  });
});

describe("void", () => {
  it("voids a session where nothing was served, and refuses when food was served", async () => {
    const t = await addTable(N.shopId, "V1");
    const o = await order(N, t.token, [{ item_id: N.itemId, qty: 1 }]);
    await move(N, o.orderId, "pending", "cancelled", "walked out");
    const r = await app.inject({ method: "POST", url: `/staff/sessions/${o.sessionId}/void`, headers: bearer(tok[N.shopId]!.worker), payload: {} });
    assert.equal(r.statusCode, 200);
    assert.equal((await ownerDb.tableSession.findUniqueOrThrow({ where: { id: o.sessionId } })).status, "void");

    const t2 = await addTable(N.shopId, "V2");
    const o2 = await order(N, t2.token, [{ item_id: N.itemId, qty: 1 }]);
    await serve(N, o2.orderId);
    const r2 = await app.inject({ method: "POST", url: `/staff/sessions/${o2.sessionId}/void`, headers: bearer(tok[N.shopId]!.worker), payload: {} });
    assert.equal(r2.json().error.code, "HAS_SERVED_ITEMS");
  });

  it("the board snapshot lists open bills with totals and kitchen counts", async () => {
    const snap = (await app.inject({ method: "GET", url: "/staff/snapshot", headers: bearer(tok[N.shopId]!.worker) })).json();
    const v2 = snap.sessions.find((s: { table: string }) => s.table === "V2");
    assert.ok(v2);
    assert.equal(v2.total_so_far, "180.00");
    assert.equal(v2.in_kitchen, 0);
  });

  it("the Bills tab shows the amount the receipt will charge, service charge included", async () => {
    await ownerDb.shop.update({ where: { id: N.shopId }, data: { service_charge_rate: 10 } });
    try {
      const t = await addTable(N.shopId, "V3");
      const o = await order(N, t.token, [{ item_id: N.itemId, qty: 1 }]);
      await serve(N, o.orderId);
      const snap = (await app.inject({ method: "GET", url: "/staff/snapshot", headers: bearer(tok[N.shopId]!.worker) })).json();
      const shown = snap.sessions.find((s: { table: string }) => s.table === "V3");
      assert.equal(shown.total_so_far, "198.00");
      assert.equal(shown.service_charge, "18.00");
      assert.equal((await close(N, o.sessionId)).json().document.total, shown.total_so_far);
    } finally {
      await ownerDb.shop.update({ where: { id: N.shopId }, data: { service_charge_rate: 0 } });
    }
  });

  it("an order sent while the bill is being closed starts a new bill, not the paid one", async () => {
    const t = await addTable(N.shopId, "V4");
    const o = await order(N, t.token, [{ item_id: N.itemId, qty: 1 }]);
    await serve(N, o.orderId);
    let late!: ReturnType<typeof order>;
    await ownerDb.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM table_sessions WHERE id = ${o.sessionId}::uuid FOR UPDATE`;
      late = order(N, t.token, [{ item_id: N.itemId, qty: 1 }]);
      await new Promise((r) => setTimeout(r, 400)); // the order is now waiting on the bill
      await tx.tableSession.update({ where: { id: o.sessionId }, data: { status: "paid", closed_at: new Date(), paid_at: new Date(), payment_method: "cash" } });
    });
    const l = await late;
    assert.notEqual(l.sessionId, o.sessionId);
    assert.equal((await ownerDb.tableSession.findUniqueOrThrow({ where: { id: l.sessionId } })).status, "open");
  });
});


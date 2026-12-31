import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { InvoiceDoc } from "../src/invoices/document.js";
import { COLS, PDF_COLS, layout, renderPdf } from "../src/invoices/render.js";

const line = (name: string, qty: number, price: number) => ({ name, qty, unit_price: String(price), amount: String(qty * price), exempt: false });
const bill = (over: Partial<InvoiceDoc> = {}): InvoiceDoc => ({
  kind: "bill", number: null, issued_at: "2026-12-31T10:15:00Z", table: "T1", orders: ["A7", "A8"],
  shop: { name: "Garuda Bar & Cafe", tin: null, registered: false, prices_include_gst: true, gst_rate: "5", service_charge_rate: "0" },
  lines: [line("Strawberry Ice Cream", 1, 150), line("Vanilla Espresso Martini", 2, 450)],
  taxable_net: "0", exempt_net: "0", subtotal: "1050", service_charge: "0", service_charge_gst: "0", gst_total: "0", rounding: "0", total: "1050",
  payment_method: "cash", ...over,
});

describe("receipt paper", () => {
  it("keeps every line inside the paper and every dish name whole", () => {
    const long = bill({
      kind: "proforma", in_kitchen: 2, orders: Array.from({ length: 12 }, (_, i) => `A${i + 95}`),
      shop: { ...bill().shop, name: "The Very Long Named Restaurant and Bar of Thimphu", registered: true, tin: "TIN123" },
      lines: [line("Grilled chicken with red rice and seasonal vegetables", 12, 1250), line("Z".repeat(60), 1, 5)],
    });
    for (const cols of [COLS, PDF_COLS]) {
      const text = layout(long, cols).map((l) => l.text);
      assert.ok(text.every((t) => t.length <= cols), `${cols} columns`);
      for (const word of ["Grilled", "chicken", "seasonal", "vegetables", "15000.00", "#A106"]) assert.ok(text.some((t) => t.includes(word)), word);
      assert.equal(text.join("").match(/Z/g)?.length, 60);
    }
  });

  it("makes a PDF page the size of the receipt paper, 72 x 210 mm", () => {
    const pdf = renderPdf(bill()).toString("latin1");
    assert.deepEqual(pdf.match(/MediaBox \[[^\]]+\]/g), ["MediaBox [0 0 204.09 595.28]"]);
    assert.ok(pdf.includes("(Orders: #A7, #A8)"));
  });

  it("puts all text inside the page, over more pages when the bill is long", () => {
    const pdf = renderPdf(bill({ kind: "proforma", shop: { ...bill().shop, registered: true }, lines: Array.from({ length: 60 }, (_, i) => line(`Dish ${i}`, 1, 100)) })).toString("latin1");
    assert.ok(pdf.match(/MediaBox/g)!.length > 1);
    const drawn = [...pdf.matchAll(/\/F1 ([\d.]+) Tf ([\d.-]+) ([\d.-]+) Td \((.*)\) Tj/g)];
    assert.ok(drawn.length > 60);
    for (const [, size, x, y, t] of drawn) {
      const width = t!.replace(/\\(.)/g, "$1").length * 0.6 * Number(size);
      assert.ok(Number(x) >= 8 && Number(x) + width <= 196.5 && Number(y) >= 8 && Number(y) < 587, t);
    }
  });
});

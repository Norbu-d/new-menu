import type { InvoiceDoc } from "./document.js";
import { pdfFromLines } from "./pdf.js";
import { paidByLabel } from "../billing/paymentApps.js";

/**
 * One text layout drives both outputs for the 80 mm receipt roll:
 *  - ESC/POS bytes, 48 columns (Font A),
 *  - a 72 mm wide PDF, 36 columns: fewer and bigger letters, because a PDF is printed as a picture.
 * ASCII only: printers' code pages and the PDF base-14 fonts cannot show Dzongkha script.
 */
export const COLS = 48;
export const PDF_COLS = 36;
export type Style = "normal" | "bold" | "title";
export type Line = { text: string; style: Style; center?: boolean };


const ascii = (s: string) => s.normalize("NFKD").replace(/[^\x20-\x7e]/g, "?");
const nu = (v: string) => Number(v).toFixed(2);
const two = (l: string, r: string, w: number) => {
  const left = ascii(l);
  const room = Math.max(1, w - r.length - 1);
  return (left.length > room ? left.slice(0, room) : left).padEnd(w - r.length) + r;
};
/** Break at spaces so no line is wider than `w`; a longer single word is cut into pieces. */
function wrap(s: string, w: number): string[] {
  const out: string[] = [];
  let rest = s;
  while (rest.length > w) {
    const at = rest.lastIndexOf(" ", w);
    const cut = at > 0 ? at : w;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  return [...out, rest];
}

/** "11 Dec 2026 19:42" in Asia/Thimphu. */
export function thimphuDate(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Thimphu",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
    .format(new Date(iso))
    .replace(",", "");
}

/** "Order: #A8", or "Orders: #A8, #A9, ..." over as many lines as the paper needs. */
function orderLines(codes: string[], cols: number): string[] {
  const head = codes.length === 1 ? "Order: " : "Orders: ";
  const out = [head];
  codes.forEach((c, i) => {
    const t = `#${c}${i < codes.length - 1 ? ", " : ""}`;
    if ((out[out.length - 1]! + t).trimEnd().length > cols) out.push(" ".repeat(head.length));
    out[out.length - 1] += t;
  });
  return out.map((t) => t.trimEnd());
}

export function layout(doc: InvoiceDoc, cols = COLS): Line[] {
  const L: Line[] = [];
  const add = (text: string, style: Style = "normal", center = false) =>
    wrap(ascii(text), cols).forEach((t) => L.push({ text: t, style, center }));
  const rule = (ch = "-") => ch.repeat(cols);
  const reg = doc.shop.registered;
  const rate = Number(doc.shop.gst_rate).toString();

  add(doc.shop.name, "bold", true);
  if (reg && doc.shop.tin) add(`TIN: ${doc.shop.tin}`, "normal", true);
  const title = {
    tax_invoice: "TAX INVOICE",
    bill: "BILL",
    proforma: reg ? "PROFORMA - NOT A TAX INVOICE" : "BILL (UNPAID)",
    credit_note: "CREDIT NOTE",
  }[doc.kind];
  add(title, "title", true);
  L.push({ text: "", style: "normal" });

  if (doc.number) add(`${doc.kind === "credit_note" ? "Credit note" : "Invoice"} No: ${doc.number}`);
  add(`Date: ${thimphuDate(doc.issued_at)}`);
  add(doc.pickup ? `Pickup: ${doc.pickup}` : `Table: ${doc.table}`);
  if (doc.orders?.length) orderLines(doc.orders, cols).forEach((t) => add(t, "bold"));
  if (doc.credit) {
    add(`Against invoice: ${doc.credit.original_number ?? "(bill, no serial)"} of ${thimphuDate(doc.credit.original_date)}`);
    add(`Reason: ${doc.credit.reason}`);
  }
  add(rule());
  add(two("Item", "Qty      Amount", cols));
  add(rule());

  const lineRow = (l: InvoiceDoc["lines"][number]) => {
    const right = `${String(l.qty).padStart(3)}  ${nu(l.amount).padStart(10)}`;
    const [first, ...more] = wrap(ascii(l.name), cols - right.length - 1);
    add(two(first!, right, cols));
    more.forEach((t) => add(t));
    if (l.qty > 1) add(`  @ ${nu(l.unit_price)}`);
  };
  const taxable = doc.lines.filter((l) => !l.exempt);
  const exempt = doc.lines.filter((l) => l.exempt);
  taxable.forEach(lineRow);
  if (exempt.length) {
    add("Exempt supplies:", "bold");
    exempt.forEach(lineRow);
  }
  add(rule());

  const sum = (label: string, v: string) => add(two(label, nu(v), cols));
  if (reg) {
    sum("Taxable value", doc.taxable_net);
    if (Number(doc.exempt_net)) sum("Exempt value", doc.exempt_net);
  } else {
    sum("Subtotal", doc.subtotal);
  }
  if (Number(doc.service_charge)) sum(`Service charge ${Number(doc.shop.service_charge_rate)}%`, doc.service_charge);
  if (reg) sum(`GST ${rate}%`, doc.gst_total);
  if (Number(doc.rounding)) sum("Rounding", doc.rounding);
  add(rule("="));
  add(two(doc.kind === "credit_note" ? "TOTAL CREDITED (Nu)" : "TOTAL (Nu)", nu(doc.total), cols), "bold");
  add(rule("="));
  if (doc.payments?.length) {
    add(doc.kind === "proforma" ? "Paid so far:" : "Paid by:");
    doc.payments.forEach((p) => sum(`  ${p.label}`, p.amount));
    if (doc.kind === "proforma") add(two("LEFT TO PAY (Nu)", nu(String(doc.payments.reduce((left, p) => left - Number(p.amount), Number(doc.total)))), cols), "bold");
  } else if (doc.payment_method) add(`Paid by: ${paidByLabel(doc.payment_method, doc.payment_app)}`);
  if (doc.in_kitchen) add(`Note: ${doc.in_kitchen} order(s) still in the kitchen, not on this bill.`);
  if (reg) add(doc.shop.prices_include_gst ? `Menu prices include ${rate}% GST.` : `GST ${rate}% added to menu prices.`);
  L.push({ text: "", style: "normal" });
  if (doc.kind !== "credit_note") add("Thank you. Kadrinchey la!", "normal", true);
  return L;
}

// ─── ESC/POS ────────────────────────────────────────────────────────────────
const ESC = 0x1b;
const GS = 0x1d;

export function renderEscPos(doc: InvoiceDoc): Buffer {
  const out: number[] = [ESC, 0x40]; // init
  const text = (s: string) => out.push(...Buffer.from(s + "\n", "latin1"));
  for (const l of layout(doc)) {
    out.push(ESC, 0x61, l.center ? 1 : 0); // align
    if (l.style === "title") out.push(GS, 0x21, 0x11); // double width + height
    if (l.style !== "normal") out.push(ESC, 0x45, 1); // bold on
    text(l.style === "title" ? l.text.slice(0, COLS / 2) : l.text);
    if (l.style !== "normal") out.push(ESC, 0x45, 0);
    if (l.style === "title") out.push(GS, 0x21, 0x00);
  }
  out.push(ESC, 0x64, 4); // feed 4 lines
  out.push(GS, 0x56, 0x42, 0x00); // partial cut
  return Buffer.from(out);
}

export function renderPdf(doc: InvoiceDoc): Buffer {
  return pdfFromLines(layout(doc, PDF_COLS), PDF_COLS, `${doc.kind} ${doc.number ?? ""}`.trim());
}

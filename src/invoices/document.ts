import type { Shop } from "@prisma/client";
import type { Prisma } from "@prisma/client";
import type { BillTotals } from "../billing/compute.js";
import { paidByLabel } from "../billing/paymentApps.js";

/**
 * tax_invoice: GST-registered shop, paid session, consumed a serial. Says "TAX INVOICE".
 * bill:        non-registered shop, paid session. No tax line, no serial, no "TAX INVOICE" wording.
 * proforma:    open session, printable before payment. Explicitly NOT a tax invoice.
 * credit_note: full reversal of an issued bill.
 */
export type InvoiceKind = "tax_invoice" | "bill" | "proforma" | "credit_note";

/** Fully serialisable (money as strings) so it can be frozen in table_sessions.bill_snapshot. */
export type InvoiceDoc = {
  kind: InvoiceKind;
  number: string | null;
  issued_at: string;
  table: string;
  /** Pickup order: its number and the guest's name, printed instead of a table. */
  pickup?: string;
  /** Numbers of the orders this bill charges for. Absent on documents issued before it existed. */
  orders?: string[];
  shop: {
    name: string;
    tin: string | null;
    registered: boolean;
    prices_include_gst: boolean;
    gst_rate: string;
    service_charge_rate: string;
  };
  lines: { name: string; qty: number; unit_price: string; amount: string; exempt: boolean }[];
  taxable_net: string;
  exempt_net: string;
  subtotal: string;
  service_charge: string;
  service_charge_gst: string;
  gst_total: string;
  rounding: string;
  total: string;
  payment_method: string | null;
  /** Bank app for an online payment (absent on documents issued before it existed). */
  payment_app?: string | null;
  /** Paid in parts (D-39): each payment as printed. On a proforma, what was paid so far. */
  payments?: { label: string; amount: string }[];
  in_kitchen?: number;
  credit?: { reason: string; original_number: string | null; original_date: string };
};

export function buildDoc(a: {
  kind: InvoiceKind;
  shop: Shop;
  table: string;
  pickup?: string;
  orders?: string[];
  bill: BillTotals;
  number: string | null;
  issuedAt: Date;
  paymentMethod: string | null;
  paymentApp?: string | null;
  payments?: { payment_method: string; payment_app: string | null; amount: Prisma.Decimal }[];
  inKitchen?: number;
}): InvoiceDoc {
  const s = a.shop;
  const b = a.bill;
  return {
    kind: a.kind,
    number: a.number,
    issued_at: a.issuedAt.toISOString(),
    table: a.table,
    ...(a.pickup ? { pickup: a.pickup } : a.orders?.length ? { orders: a.orders } : {}),
    shop: {
      name: s.name,
      tin: s.tin,
      registered: s.gst_registered,
      prices_include_gst: s.prices_include_gst,
      gst_rate: s.gst_rate.toFixed(2),
      service_charge_rate: s.service_charge_rate.toFixed(2),
    },
    lines: b.lines.map((l) => ({ name: l.name, qty: l.qty, unit_price: l.unit_price.toFixed(2), amount: l.amount.toFixed(2), exempt: l.exempt })),
    taxable_net: b.taxable_net.toFixed(2),
    exempt_net: b.exempt_net.toFixed(2),
    subtotal: b.subtotal.toFixed(2),
    service_charge: b.service_charge.toFixed(2),
    service_charge_gst: b.service_charge_gst.toFixed(2),
    gst_total: b.gst_total.toFixed(2),
    rounding: b.rounding.toFixed(2),
    total: b.total.toFixed(2),
    payment_method: a.paymentMethod,
    ...(a.paymentApp ? { payment_app: a.paymentApp } : {}),
    ...(a.payments?.length ? { payments: a.payments.map((p) => ({ label: paidByLabel(p.payment_method, p.payment_app), amount: p.amount.toFixed(2) })) } : {}),
    ...(a.inKitchen ? { in_kitchen: a.inKitchen } : {}),
  };
}

/** Credit note document: the frozen original, re-labelled, with its own number, date and reason. */
export function creditNoteDoc(original: InvoiceDoc, a: { number: string | null; issuedAt: Date; reason: string }): InvoiceDoc {
  return {
    ...original,
    kind: "credit_note",
    number: a.number,
    issued_at: a.issuedAt.toISOString(),
    credit: { reason: a.reason, original_number: original.number, original_date: original.issued_at },
  };
}

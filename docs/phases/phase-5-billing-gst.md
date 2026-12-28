# Phase 5 — Sessions, billing & GST invoices

**Status:** DONE

## Goal
Close a table, produce a correct bill, and produce a GST-compliant tax invoice for shops that are
registered — the feature that wins the sale.

## Done
- Migrations: `shop_service_charge`, `credit_notes` (+ RLS, append-only grant, credit serial series),
  `credit_notes_shop_fk` (fix-up), `session_bill_snapshot` (issued document frozen as JSON, D-18).
- `src/billing/compute.ts` -> served lines only, merge rounds, per-line GST summed, net subtotal,
  service charge (+GST if registered), round to whole Nu; invariant subtotal+sc+gst+rounding = total.
- `src/billing/session.ts` -> `GET /staff/sessions/:id/bill[.pdf|.escpos]` (proforma while open),
  `POST .../close` {payment_method} (blocked while orders cook; TIN required if registered),
  `POST .../void` (nothing served), owner `POST /owner/sessions/:id/credit-note` (+ `.pdf|.escpos`).
- `src/invoices/serial.ts` -> counter row FOR UPDATE inside the close tx; separate credit series.
- `src/invoices/document.ts`, `render.ts` (48-col layout -> ESC/POS bytes), `pdf.ts` (A5 Courier, no deps).
  Kinds: TAX INVOICE / BILL / PROFORMA - NOT A TAX INVOICE / CREDIT NOTE.
- Board snapshot lists open bills; staff PWA "Bills" tab: print (PDF / RawBT thermal), Paid: Cash/mBoB/Other.
- `tests/billing.test.ts` -> arithmetic, concurrent closes = gapless serials, rollback consumes none,
  reprint unchanged after settings edit, credit notes, non-registered shop, void. 84 tests green.
- Added later: `src/billing/paymentApps.ts` -> bills close as cash, online (with the bank app) or other, and
  Today splits online takings by bank (D-21).

## Remaining
- (none)

## Notes for later phases
- Phase 6: revenue = served lines; net out `credit_notes` by issued_at; GST due = `gst_total` of
  paid sessions minus credit notes. Void sessions carry no money.
- D-18 assumption (GST on service charge) must be confirmed by an accountant before go-live.
- Buyer name/TIN on B2B invoices is not captured yet.

## Gotchas
- Fulfillment and settlement are separate (D-04). "Served" does not mean "paid" and the bill must be
  printable before payment.
- Revenue reporting counts `status = served`; GST is due on the supply. These two numbers are not the
  same and both have to be derivable. Do not collapse them.
- Serial gaps are a compliance problem, so the counter increment and the session close must be in ONE
  transaction. A sequence will leave gaps on rollback — that is why it is a counter row.
- Rounding: compute GST on the line, then sum. Do not compute on the total, or the bill will disagree
  with the line items by a chhertum and an owner will call about it.

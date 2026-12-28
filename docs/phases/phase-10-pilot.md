# Phase 10 — Pilot in one restaurant

**Status:** READY TO START (needs a restaurant, its devices and Nidup)

## Goal
One real restaurant runs a normal week on it, on its own phones, tablet and printer.

## Done
- Every flow clicked through in headless Edge, and the fixes of 27 December tested in a demo copy at
  phone and tablet sizes. Nothing has been tried on real hardware yet.
- `docs/pilot-checklist.md` -> printable sheet for the visit, covering everything below.

## Remaining
Needs Phase 9 first if the restaurant's real sales go through it. A hardware check in a demo shop does not.
- [ ] Set up the shop with `docs/onboarding.md`; owner changes the temporary password on day one.
- [ ] Guest phone: scan a printed QR, turn pages, send a long order with the keyboard open, and check the
      send button stays in view (`src/menu/render.ts`).
- [ ] Guest phone: lose the connection while sending, add a dish, send again. Nothing lost or doubled
      (`src/menu/cartScript.ts`).
- [ ] Kitchen tablet: install the staff app, hear the alarm in a noisy kitchen, read the board from a step
      away (`public/staff/`).
- [ ] Kitchen tablet: switch Wi-Fi off during service, accept and serve orders, switch it on, and check
      the queued actions arrive (`public/staff/app.js`).
- [ ] Printer: QR sheet on the shop's printer, scanned from the table under evening light
      (`src/owner/tables.ts`).
- [ ] Printer: thermal receipt, if the shop uses one (`src/invoices/render.ts`).
- [ ] One evening of real bills: compare the Today variance with the cash drawer and bank app
      (`src/reports/reconcile.ts`).
- [ ] Ask the shop: are the bank names on the Bills screen right (`src/billing/paymentApps.ts`), which
      messenger is always open on the counter phone (Phase 8), and how are fridge drinks sold (Phase 12)?
- [ ] Write down what staff asked for or got wrong, and turn it into tasks here before a second shop.

## Gotchas
- Test orders in a client's shop land in their real numbers. Practise in a demo shop.
- An accountant must confirm GST on the service charge (D-18) before the shop issues tax invoices.
- Tablets need the updated staff app: close and reopen it once after a release.

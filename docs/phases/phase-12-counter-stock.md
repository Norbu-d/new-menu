# Phase 12 — Counter sales & stock

**Status:** BUILT AND TESTED, not live

## Goal
Sell fridge drinks and shelf snacks without a table, and know how many are left.

## Done
- D-31 -> how a counter sale is stored, and why stock counts are optional.
- `src/staff/counter.ts`, Counter tab in `public/staff/app.js` -> pick items, take payment, normal bill and
  serial through `src/billing/session.ts`. A sale cut off by a lost connection is finished, never doubled.
- `src/orders/stock.ts` -> lowers counts with the order (`src/orders/create.ts`) and returns them on every
  cancel or removal (`src/staff/board.ts`, `src/staff/lines.ts`, `src/orders/status.ts`). Sold out at zero.
- `src/owner/menu.ts`, `public/owner/app.js` -> count, add a delivery, correct or stop, with who and when.
- `src/owner/dashboard.ts`, `src/reports/reconcile.ts` -> counter sales inside the totals, and shown apart.
- `src/owner/tables.ts` -> the hidden table is never listed, printed or renamed.
- `tests/counter.test.ts` -> 14 tests, including guests racing for the last items and serials with no gaps.

## Remaining
- [ ] Ask the pilot shop (Phase 10) how fridge drinks are sold today and whether they want counts. Counts
      stay off until the owner starts one, so nothing has to be removed if they don't.
- [ ] Ask whether a shop with a service charge wants it on counter sales. Today it applies, as on any bill.

## Gotchas
- A counter sale must count in the variance number (D-19), or it becomes the new place to skim.
- Lower the count in the same transaction as the order, or two guests can buy the last one.
- A replayed order (same client reference) must not lower the count twice.

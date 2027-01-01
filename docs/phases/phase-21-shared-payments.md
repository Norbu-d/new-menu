# Phase 21 - One bill, several payments

**Status:** built on branch `shared-payments`, not live. Decision: D-39.

## Done
- [x] "Pay in parts or share" on a bill: an amount or an equal share, then cash, bank app or other, until nothing is left.
- [x] One receipt that lists every payment. A bill printed before the last payment says what is left.
- [x] The owner's cash, bank and per-app figures count each part where it belongs.
- [x] A payment can be taken off while the bill is open. A payment sent twice counts once.
- [x] Tried in a real browser at tablet and phone size. Tests: `tests/part-payments.test.ts`.

## Files
- `src/billing/payments.ts` -> take a payment, take one off
- `src/billing/session.ts` -> closing a bill knows what was paid already
- `src/reports/reconcile.ts`, `src/invoices/*`, `src/staff/snapshot.ts`, `public/staff/app.js`
- `prisma/migrations/20270102090000_shared_payments/` -> one new table, nothing existing changes

## Gotchas
- Staff shell is v26. When merging another staff change, VERSION in `app.js` and CACHE in `sw.js` must be equal and higher than what is live.
- Going back to an older version is safe only when no open bill is partly paid: the older board would ask for the full amount.

## Remaining
- [ ] Nidup tries it, then it goes live.
- [ ] Later, if clients ask: parts for counter sales and pickup, and advance money for phone orders.

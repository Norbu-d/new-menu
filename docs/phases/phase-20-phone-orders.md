# Phase 20 - Phone orders

**Status:** BUILT on branch `phone-orders` (from e009e7a), not live. Decision: D-38.
**Goal:** staff save what a caller orders, for a time, to collect or to eat in. The kitchen is told in time.

## Done
- [x] Phone tab: form (name, number, day, time, dishes with notes, note), waiting orders by day, change, cancel.
- [x] Rings as a New ticket at the chosen time before. "Start cooking" makes the real order.
- [x] Eat in: "They are here" puts it on a table's bill, before or after cooking starts.
- [x] Super admin switch per restaurant, off by default. Cancelled before cooking shows on the owner's Cancellations page.

## Files
- `src/phone/*`, `public/staff/phone.js`, `prisma/migrations/20270101090000_phone_orders/`, `tests/phone.test.ts`

## Merging
- Branch `board-self-update` (d1dd124) also changes `public/staff/app.js`, `app.css`, `index.html` and `sw.js`. After
  merging, VERSION in `app.js` and CACHE in `sw.js` must be the same, at least `staff-shell-v24`.
- Its idle check waits 10 minutes when a text box is filled, so a half-typed phone order is not lost at once.

## Gotchas
- Stock is not reserved for a waiting order. Sold out at the time: staff change the order, then start it.
- A waiting order is not in `orders`. Anything that lists orders will not show it, on purpose.
- Going back to the older version is safe for data, but waiting phone orders are not shown until the new one is back.

## Remaining
- [ ] Nidup looks at the demo. Merge, back up, release, then switch it on per restaurant.

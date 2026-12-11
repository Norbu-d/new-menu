# Phase 3 — Customer menu & ordering

**Status:** DONE

## Goal
A no-login customer flow: scan, see the menu, order, see a running total and a status page — under the
100 KB page budget.

## Done
- Migrations: `orders_client_ref` (idempotency key), `session_one_open_per_table` (partial unique index,
  raw SQL), `public_order_lookup` (`order_shop_by_public_id()` SECURITY DEFINER for the status page).
- `src/menu/public.ts` -> `GET /m/:slug/t/:token`; shows menu + running bill. Scanning does NOT open a
  session; the first order does (no empty bills from walk-aways). Token rotation = new token + version++.
- `src/menu/render.ts` + `cartScript.ts` -> server HTML, inline CSS, nonce CSP, no-referrer; vanilla cart
  in sessionStorage with per-line notes. Demo menu = 3.5 KB gzipped.
- `src/menu/context.ts` -> signed httpOnly customer cookie `cid`, slug -> shop, token -> table.
- `src/orders/create.ts` -> per-shop advisory lock, client_ref replay, sold-out/deleted/other-shop items
  refused, open-or-join session, price + GST snapshots, `order_events` row, publish `order.created`.
- `src/orders/status.ts` -> `GET /order/:publicId` (HTML, 15 s refresh) + `/status.json`.
- `src/lib/money.ts` (per-line GST, totals, Nu format), `businessDay.ts` (Thimphu, cutoff), `ratelimit.ts`
  (table + device, loose IP backstop), `html.ts` (escape, page shell), `src/events/bus.ts` (per-shop bus).
- Tests: `tests/ordering.test.ts` (incl. 100 KB gzip budget on a 120-item menu, concurrent first orders,
  XSS escaping) + `tests/money.test.ts`. 49 tests green.

## Remaining
- (none)

## Notes for later phases
- `order.created` is published after commit on `src/events/bus.ts`; Phase 4 SSE subscribes there.
- Short codes reset per business day (A1..A99, B1..). Status page polls via meta refresh, no JS.
- Not browser-tested yet: click-through the cart on a real phone before the demo video.

## Gotchas
- The running total on the customer's phone is the anti-skimming mechanism — the customer becomes the
  auditor. It is a core feature, not cosmetic. Do not hide it behind a tap.
- Token goes in the **path**, not a query string: avoids referrer leakage and copy-paste sharing.
- Prices displayed must respect `prices_include_gst`; show whether GST is included, because consumers
  are newly sensitive to it.
- Page budget is enforced, not aspirational — add a CI size check before this phase closes.
- A new scan of a table with an open session JOINS it. It must not open a second session, or one table
  ends up with two bills.

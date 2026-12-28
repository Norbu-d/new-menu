# Phase 6 — Owner dashboard & reconciliation

**Status:** DONE

## Goal
The differentiator: an absentee owner can see revenue and spot skimming in under a minute.

## Done
- Migrations: `order_items_line_total` (frozen customer-facing line value, backfilled),
  `orders_history_index` (shop_id, created_at, id), `day_reconciliations` (+ RLS, no DELETE grant).
- `src/reports/period.ts` -> business-date ranges from `business_day_cutoff` in Asia/Thimphu (SQL + TS).
- `src/reports/reconcile.ts` -> `GET /owner/reconcile`, `PUT /owner/reconcile/:date` (bank figure),
  blind `POST /staff/cash-declaration` -> one variance number + status (D-19).
- `src/owner/dashboard.ts` -> served revenue by day/month, top dishes, cancels before/after accept,
  GST billed/credited/due. `src/reports/fraud.ts` -> per staff + device rates, every post-accept cancel
  with reason, by hour, near-close (60 min before last bill) cancels and voids.
- `src/owner/orders.ts` (cursor pagination), `menu.ts` (CRUD, soft delete), `tables.ts` (QR SVG,
  printable sheet, regenerate = new token + version++), `settings.ts` (TIN rule, prefix lock), `index.ts`.
- `public/owner/*` -> owner web app: Today (variance), Revenue, Cancellations, Orders, Menu,
  Tables & QR, Devices (revoke), Settings. `src/lib/static.ts` now serves both PWAs.
- `tests/owner.test.ts` -> sweep of every `/owner` route = 403 for workers, variance scenario,
  01:30 cutoff, pagination completeness, QR regeneration. 100 tests green.

### Added after the phase closed
- `src/owner/account.ts` -> owners change their password and the staff PIN in Settings.
- `src/owner/orders.ts` -> owner cancels a served order, takes a dish off it, or refunds a paid bill.
- `src/media/images.ts` -> logo, cover and dish photo uploads, dish descriptions (D-26).
- `src/onboard/` -> `npm run new-shop`, one shop or a batch from spreadsheets (`docs/onboarding.md`).
- `src/owner/tables.ts` -> tables sort T2 before T10 in the list and on the QR sheet.

## Remaining
- (none)

## Notes for later phases
- Set `PUBLIC_BASE_URL` in production: it is printed into every table QR code.
- Owner UI clicked through in headless Edge; the real-printer check is in Phase 10.

## Gotchas
- A late-night restaurant closes after midnight. Without the configurable cutoff, every revenue report
  splits one evening across two days and the owner will not trust any of it.
- Offset pagination will break on busy shops — cursor only.
- Pre-accept cancellations are noise; post-`preparing` cancellations are the signal. Report them apart
  or the metric is useless.
- Workers must not be able to reach any revenue figure, including via a shared API response. Check the
  serializer, not just the route guard.

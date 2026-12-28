# Phase 4 — Staff order board

**Status:** DONE

## Goal
A live order list on a cheap tablet that survives a dropped connection and cannot be silently ignored.

## Done
- `src/events/sse.ts` -> `GET /staff/events?ticket=`: full snapshot on connect and after every shop event
  (250 ms debounce), 20 s heartbeat, 15 min max stream (forces re-auth), closes at once on device revoke.
  `POST /staff/events/ticket` swaps the access token for a 60 s SSE-only ticket (`src/auth/tokens.ts`).
- `src/staff/snapshot.ts` + `GET /staff/snapshot` -> same payload for the 10 s polling fallback.
- `src/staff/board.ts` -> state machine pending->preparing->served, cancel (reason required) from pending
  or preparing; served->cancelled owner-only. Expected `from` mismatch -> 409 STALE. Each change writes
  `order_events` with actor_user_id + device_id; the client's action UUID IS the event id (replay = no-op).
- `src/staff/menu.ts` -> sold-out toggle. `src/staff/ui.ts` serves `public/staff/*` (PWA shell, strict CSP).
- `public/staff/app.js` -> PIN pad, first-time tablet setup (owner signs in, registers, is logged out),
  live board, IndexedDB offline queue with optimistic display, repeating beep + banner until every new
  order is accepted or cancelled, 60 px touch targets, big short codes. `sw.js` caches the shell only.
- `tests/staff.test.ts` -> transitions, replay, stale, fraud-signature event, cross-shop, real-socket SSE.

### Added after the phase closed
- `src/staff/lines.ts` -> staff or owner take one dish off an order, logged (D-23).
- `public/staff/` -> board rebuilt after a 20-order rush: New beside Cooking, to-cook strip, quieter alarm
  (D-24). Lanes no longer overlap on phones, and the strip keeps its scroll position.
- `src/staff/snapshot.ts` -> the Bills tab shows the receipt's own total, service charge included.
- `src/events/sse.ts` -> an order placed while the board is connecting is no longer missed.

## Remaining
- (none) — Caddy `flush_interval -1` for `/staff/events` is written with the Caddyfile in Phase 7.

## Notes for later phases
- Phase 6: "cancel after accept" = `order_events` with `to_status = cancelled AND from_status <> 'pending'`.
- Clicked through in headless Edge; the real-tablet check is in Phase 10.

## Gotchas
- Cancellation **after** an order reaches `preparing` is the fraud signature. Record it as a distinct
  event so Phase 6 can count it separately from a harmless pre-accept cancel.
- Kitchens are loud and wet; the alert must be audible and the UI usable with one thumb.
- Staff shout `short_code` (A14), never the UUID. Show it large.
- Do not let the staff UI become the place `shop_id` is chosen — it comes from the token only.

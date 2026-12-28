# Phase 13 - Pickup orders (no waiter)

**Status:** BUILT on the local branch `pickup-mode`, not merged and not live. Decision: D-33.
**Goal:** a guest scans one shop QR, orders with a name, and their phone rings when the food is ready.
A shop can use tables, pickup, or both. Off by default; a shop without it works exactly as before.

## Done
- [x] One pickup QR per shop, a name box, an order number. A name in use is refused and "Dorji 2" offered.
- [x] Pay at pickup, or "pay first" (the kitchen cannot start before the payment). Payment is only recorded (D-01).
- [x] One staff board with a blue Pickup badge: New, Cooking, Ready to collect, Done. Call again. No-show.
- [x] The ring: a full green screen with sound on the phone that ordered, also after going back to the menu.
- [x] A test ring while waiting: the guest hears it and answers Yes or No; No gives help.
- [x] The ring repeats until staff tap Paid, or Collected when the order is already paid and for tables. The guest
      can quiet it for one minute at a time. Without a connection it falls silent after two minutes.
- [x] Optional ring for table orders (off by default). The table's bill works as always.
- [x] Counter screen for a TV: Preparing and Ready names, and the QR code to order.
- [x] Only the super admin switches pickup and the table ring, per restaurant (phase 14). Turning one off stops new
      orders; open ones are finished as usual.
- [x] Owner settings: when guests pay, poster, new code, link to the counter screen.
- [x] A demo that starts with a double click and uses only its own local database.

## Files
- `src/pickup/orders.ts` -> placing an order, the name rule, settings.
- `src/pickup/guest.ts` -> the pickup menu and the guest's order page. `src/pickup/ring.ts` -> ring and page watcher.
- `src/pickup/staff.ts`, `src/pickup/board.ts`, `public/staff/pickup.js` -> accept, ready, pay, collect, cancel.
- `src/pickup/screen.ts` -> counter screen. `src/pickup/owner.ts`, `public/owner/pickup.js` -> settings and poster.
- `demo/start.mjs`, `start-demo.cmd` -> the local demo.
- `tests/pickup.test.ts` -> 18 tests, including 20 phones asking for one name at the same moment.

## Checked
- 213 tests green. 161 pages of a table restaurant with 60 days of orders were the same from the release and
  from this branch. Every screen was clicked through in desktop Chrome at phone, tablet and TV sizes.

## Remaining
- [ ] Try the ring on a real iPhone and a real Android phone, with the screen locked too.
- [ ] Nidup and the client look at the demo and say what to change.
- [ ] Merge after the waiting release. With `design-and-speed`, expect to look at the staff shell version in
      `public/staff/sw.js`, `public/staff/app.js` and `public/staff/app.css`.
- [ ] Later, if clients ask: phone notifications for locked phones. On iPhone they work only after the guest
      adds the page to the Home Screen, so few guests would have them.

## Gotchas
- iPhones cannot vibrate from a web page, in any browser. Firefox on Android accepts it and does nothing.
- A web page rings only after one tap, and only while it is open. A locked phone may stay silent. That is
  why the counter screen exists. Keeping the screen awake needs https, so not over plain Wi-Fi in the demo.
- A ready order is still "preparing" in the database; the call is its own row. Do not add a status for it.
- Never open a pickup bill through the table's code path: many are open at once on one hidden table.

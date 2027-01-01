# Phase 25: staff close the shop and the QR codes stop

Status: built on branch `close-shop`, from 0ecd964. Not live. Waits for Nidup's yes. One database change: `shops.closed_at`.

- `src/staff/shop.ts`: the switch. Staff or owner, on the order board, needs a connection.
- `src/menu/closed.ts`: what "closed" means, the page guests get, and the refusal inside the order transaction.
- `src/menu/public.ts`, `src/pickup/guest.ts`, `src/orders/status.ts`: table QR, pickup QR, and no "Order more".
- `public/staff/app.js`, `app.css`, `index.html`: "Close shop" button, the closed bar on every tab, the question at unlock.
- Tests: `tests/closed.test.ts`.
- Still works while closed: open orders and bills, phone orders, counter sales, the receipt.
- Merging with drinks first and kitchen slips: every clash is "keep both"; the staff shell version must be higher than both.

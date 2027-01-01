# Phase 23 - Drinks first, food later

**Status:** BUILT on branch `drinks-first` (from 656cbef), not live. Decision: D-41.
**Goal:** a guest can have the drinks first and the food when they ask for it.

## Done
- [x] Cart asks "When do you want the food?" when it holds both. Together stays the default.
- [x] "Start my food now" on the guest's order pages and on their menu. Staff: "Start food".
- [x] Board: "Food for later" row, no ring and not in "To cook" until started. After 30 minutes: ask the guests.
- [x] Staff can hold the food of a new order from its "more" menu. Not after Accept.
- [x] Owner switch in Settings, off by default, with the list of sections read as drinks or food.

## Files
- `src/orders/drinksFirst.ts`, `src/menu/drinks.ts`, `prisma/migrations/20270103090000_drinks_first/`, `tests/drinks-first.test.ts`

## Gotchas
- Food on hold is `pending`. Anything that reacts to new orders must skip it: `isHeld` on the server, `o.held` on the board.
- Kitchen slips must not print it before it starts, and need a "take off" slip when staff hold food already on paper.
- Table orders only. Pickup, counter and phone orders have no such choice.

## Remaining
- [ ] Nidup looks at it. Back up, release, then the owner switches it on.

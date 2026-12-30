# Phase 19 - Two groups at one table, two bills

**Status:** built and tested on branch `new-guests-new-bill`, NOT live. Needs Nidup's yes. Decision: D-37.

## Done
- [x] "Guests left the table" on a bill: it goes to "Waiting to pay" and the next order opens a new bill. "Still at the table" takes it back.
- [x] "Move to new bill" on a bill and in the ticket's menu, at any stage. Also moves an order back to the earlier bill.
- [x] A phone that is new to an unpaid bill is asked: same bill or new bill. A guest who left and orders again is asked about their own bill.
- [x] The staff board says so when a phone starts a second bill while the first is unpaid.
- [x] 17 new tests, all 250 pass. Tried in a real browser with several phones and a tablet.

## Files
- `src/orders/tableBill.ts` -> which bill an order goes on
- `src/billing/split.ts` -> the two staff actions
- `src/menu/cartScript.ts`, `public/staff/app.js` -> the question and the buttons
- `prisma/migrations/20261231090000_two_bills_one_table/` -> two empty columns and the "one open bill" rule, now for the current bill only
- `tests/two-bills.test.ts`

## Gotchas
- "Guests left" is refused while food is in the kitchen; move or serve it first.
- Right after release, phones with a bill already open are asked once, because older orders do not hold the phone.
- Going back to the older app version is safe only when no table has two open bills.

## Remaining
- [ ] Release: backup, migration, push of the branch to `rebuild-qr-ordering`.

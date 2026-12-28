# Phase 14 - Super admin controls pickup, and a stronger login

**Status:** BUILT on the local branch `pickup-mode`, not merged and not live. Decision: D-34.
**Goal:** only the super admin decides which restaurant has pickup or the table ring, and the login that
decides it is hard to steal.

## Done
- [x] Two switches per restaurant on the super admin page: pickup orders, and the ring for table guests.
- [x] An owner cannot change either, also not by calling the server directly: the app's database role has no
      right to write those columns.
- [x] Turning pickup off stops new orders at once. Open ones stay on the board until staff finish them. A guest
      already being called is still called.
- [x] The plan cannot leave Full while any order is open, also a pickup order that is paid but not collected.
- [x] The authenticator code is checked inside the database. The app can no longer read its secret.
- [x] Five wrong codes in a row pause the login for 15 minutes, also after a restart of the app.
- [x] Every change needs a code from the last 10 minutes. Looking, and unlocking a tablet, do not.
- [x] A new sign-in ends the one before it, and shows the last sign-in and any wrong codes since.
- [x] Wrong codes, login resets and feature changes are in the activity list.

## Files
- `prisma/migrations/20261229100000_admin_security/` -> all of the database side.
- `src/admin/auth.ts`, `src/admin/shops.ts`, `public/admin/` -> sign-in, the code question, the switches.
- `tests/admin.test.ts` -> 22 tests. `tests/pickup.test.ts` -> turning off with orders open.

## Remaining
- [ ] Nidup tries it in the demo and says go. It goes live together with phase 13.

## Gotchas
- Way back in: `npm run new-admin -- --email ... --live --reset`. It also ends a pause.
- The migration needs the database extension pgcrypto. Neon offers it; not yet tried on the live database.
- Whoever holds the owner database address can still do everything. Protect the Neon account.
- Ten wrong passwords on the admin email also pause it for 15 minutes. That count is in memory, so someone who
  knows the email can be a nuisance, but cannot get in. A restart clears it.
- A new admin route that changes something must use admin_require_fresh in its database function.

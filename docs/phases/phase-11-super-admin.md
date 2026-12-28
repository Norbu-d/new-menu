# Phase 11 — Super admin page

**Status:** BUILT AND TESTED, not live. Waiting for Nidup to look at the demo and say go.

## Goal
Nidup, and nobody else, can see every restaurant, bring back a lost login, add a restaurant and pause one,
without typing commands. Worth building before the second or third restaurant (D-29).

## Done
- `prisma/migrations/20261228100000_operator_admin/` -> operator accounts, sessions and an append-only
  action log, plus narrow database functions. The web role has no direct access to these tables.
- `src/admin/auth.ts`, `src/admin/totp.ts` -> own login and cookie: password plus authenticator code, each
  code works once, 15 minute pause after 10 wrong tries, 8 hours at most, 30 minutes idle.
- `src/admin/cli.ts` -> `npm run new-admin` makes or resets the login. There is no sign-up page.
- `src/admin/shops.ts`, `public/admin/` -> list, reset owner password, reset staff PIN, unlock tablets, add
  a restaurant, change plan, pause and resume, activity list. Every action confirms first and is logged.
- `src/onboard/newShop.ts` -> one set of checks shared by the command and the page.
- `src/auth/guard.ts`, `src/auth/sessions.ts` -> a pause also covers people already signed in. Staff can
  still finish, print and close open bills; everything else is refused.
- `tests/admin.test.ts` -> 16 tests. Every action was also clicked through in a demo copy.

## Remaining
- [ ] Nidup looks at the demo and says go.
- [ ] After going live: Nidup makes the real login with `npm run new-admin` (see `docs/onboarding.md`).

## Left out on purpose
Charts, extra settings, signing in as an owner, deleting a restaurant, and taking payments (D-01).

## Gotchas
- This page can reach every shop, so one stolen login exposes them all. That is why it needs a second step.
- `npm run new-shop` never changes a password or PIN on a re-run. Use this page for a reset.
- An owner or staff token lives up to 15 minutes, so a reset signs them out within that time.
- One email can own only one restaurant (`src/onboard/newShop.ts`); show that error clearly.

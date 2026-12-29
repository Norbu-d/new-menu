# Phase 18 - Easier super admin login

**Status:** built on the local branch `easier-admin-login`, on top of what is live. Waits for Nidup's yes. Decision: D-36.

## Done
- [x] Own password, 12 or more characters, on the page (My login) or when making or resetting the login. Easy guesses are refused.
- [x] "This is my own laptop" at sign-in: that browser needs a code once in 10 days, for sign-ins and for changes.
- [x] Every other browser needs the code each time, as before.
- [x] A new password, a reset or "Ask for a code everywhere" ends the trust on all laptops.
- [x] Activity shows sign-ins without a code, trusted laptops and password changes.

## Files
- `src/admin/auth.ts`, `src/admin/password.ts`, `src/admin/cli.ts`, `public/admin/`
- `prisma/migrations/20261230100000_admin_trusted_laptop/` -> one table, one column, seven functions, one trigger

## Gotchas
- Trust belongs to one browser and one address: menuqrbhutan.com and the onrender.com address count apart.
- Clearing the browser's cookies ends it on that laptop.
- The older command line tool still works with the new database: the trigger ends the trust.

## Remaining
- [ ] Nidup's yes, a fresh backup with its restore test, then the push.

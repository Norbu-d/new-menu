# Phase 2 — Auth & tenancy

**Status:** DONE

## Goal
The only login in the system, done properly, plus the tenant isolation layer every later phase depends on.

## Done
- `prisma/migrations/*_auth_state` -> `auth_sessions` table (refresh rotation) + device lockout columns (D-17).
- `prisma/migrations/*_rls_app_role` -> `qrmenu_app` role (NOLOGIN in migration, password set out of band),
  per-table grants, ENABLE + FORCE RLS on all 12 shop tables, `order_events` append-only,
  `shops` readable by all / updatable by own shop, `auth_owner_candidates()` SECURITY DEFINER for login.
- `DATABASE_URL` = app role (runtime), `DIRECT_DATABASE_URL` = owner role (migrate + seed). `npm run db:app-role`.
- `src/db/tenant.ts` -> `withTenant` via `set_config('app.shop_id', id, true)` inside `$transaction`.
- `src/auth/hash.ts` argon2id (64 MB / 3 / 1) for humans, sha256 for 256-bit machine secrets.
- `src/auth/tokens.ts` HS256 access token (15 min, alg pinned) + `<shop>.<row>.<secret>` cookie credentials.
- `src/auth/sessions.ts` refresh rotation, reuse -> revoke family, worker sessions bound to device cookie.
- `src/auth/owner.ts`, `pin.ts`, `device.ts`, `guard.ts`, `index.ts` (refresh, logout, me), `schemas.ts`.
- PIN lockout 5 -> 15 min per device, row-locked counter; failures logged with device_id, never the PIN.
- `tests/tenancy.test.ts` + `tests/auth.test.ts` -> 25 tests incl. deliberate cross-tenant read/write. `npm test`.

## Remaining
- (none)

## Notes for later phases
- New shop table = new migration that GRANTs to `qrmenu_app` and adds the policy; the tenancy test fails otherwise.
- No login rate limit beyond argon2 cost + PIN lockout yet; `src/lib/ratelimit.ts` lands in Phase 3.
- Prod: the migration role needs BYPASSRLS (FORCE RLS binds the owner too). Set app role password in Phase 7.

## Gotchas
- **The pgBouncer trap:** if a pooler is ever added in session mode, `SET LOCAL` leaks the previous
  request's `shop_id` to the next request. Transaction pooling only, and `SET LOCAL` must be inside the
  same transaction as the query — that is the whole reason `withTenant` exists.
- RLS does not apply to the table owner role. If DATABASE_URL points at the owner, every policy is a
  no-op and the isolation is fake. Verify with a deliberate cross-tenant query in a test.
- Never log a PIN, a token, or a device secret — not even at debug level.
- `shop_id` from the token, always. A handler that reads it from body/query/header is a bug (progress.md).

# Phase 7 — Deployment & backups

**Status:** DONE (WAL archiving deferred, see Remaining)

## Goal
One VPS, HTTPS, and a restore you have actually tested — plus printable QR codes that survive a table.

## Done
- `Dockerfile` -> two-stage node:20-bookworm-slim (glibc for Prisma + argon2; build stage has a
  toolchain because argon2's prebuilt binary is rejected on bookworm). Non-root, healthcheck on
  `/health`, `TZ=Asia/Thimphu`. The prisma CLI is a runtime dependency so the same image migrates.
- `docker-compose.yml` -> db (postgres:16, named volume, no public port), app (runtime role
  `qrmenu_app` so RLS applies, no public port), caddy (80/443, cert volume kept), `migrate` one-shot
  under the `ops` profile. Every secret is `:?`-required, so a missing one fails before start.
- `ops/set-app-role-password.mjs` -> enables login for `qrmenu_app`; password quoted by Postgres
  `format(%L)`, never concatenated. The migration itself never holds a password.
- `Caddyfile` -> automatic HTTPS, HSTS, nosniff, `Server` header dropped; compression skipped and
  `flush_interval -1` on `/staff/events` so SSE is never buffered. Validated with `caddy validate`.
- `ops/backup.sh` -> `pg_dump -Fc` streamed straight into age (or gpg): no plaintext on disk. Writes a
  row-count manifest, pushes both off-box with rclone, refuses to run without encryption or without a
  remote (`BACKUP_ALLOW_LOCAL_ONLY=1` overrides), 30-day local retention, optional dead-man ping.
- `ops/restore-test.sh` -> decrypts, restores into a throwaway postgres:16, diffs every table's count
  against the manifest. Waits on TCP (the image's init server races a socket check).
- `ops/deploy.sh` -> build, backup (skipped only on an empty DB), migrate, start. A dump precedes
  every production migration by construction.
- `.env.production.example` -> every variable with how to generate it.
- Short QR link: `GET /q/:token` (SECURITY DEFINER `table_slug_by_token`, active tables only, 302,
  no-store). `tables.token` now globally unique. QR is level Q, 4-module quiet zone, ~version 4.
- Print sheet (`/owner/tables/qr-sheet`) -> A4 two-up, orange frame (unlike the square bank QR),
  "MENU" heading, big table label, printed fallback URL, "Menu only, not a payment code".
- Verified locally: full stack via `ops/deploy.sh` (fresh and repeat), HTTPS + redirect + HSTS through
  Caddy, app querying as `qrmenu_app`, age-encrypted backup, restore drill passes, tampered manifest
  fails, unencrypted / local-only backup refused. 102 tests green.

## Remaining
- [ ] WAL archiving (e.g. wal-g to the same off-box remote) once there are paying shops. Until then the
      worst case is losing up to a day: nightly dump only.
- [ ] Dzongkha "MENU" label: `QR_LABEL_DZONGKHA` in `src/owner/tables.ts` is empty until a native
      speaker supplies the text. English-only until then.
- [ ] On the real VPS: `rclone config`, keep the age PRIVATE key off the VPS, cron `backup.sh` nightly,
      run `restore-test.sh` once by hand, then monthly.

## Notes for later phases
- This is the VPS path. The app currently runs on Render + Neon (D-28); that work is in Phase 9.

## Gotchas
- The off-box encrypted dump is the one thing that cannot be deferred. A dead VPS with no off-box dump
  means every shop's revenue history is gone and the business is over.
- Take a dump immediately before every production migration, not just nightly (`ops/deploy.sh` does).
- Postgres in Docker with a bind mount on a cheap VPS invites permission and fsync problems — use a
  named volume.
- Laminate or use acrylic stands. Paper QR stickers on restaurant tables stop scanning within weeks.
- Caddy rejects an empty `email`, so `ACME_EMAIL` is required.
- Regenerating or deactivating a table kills both its long URL and its `/q/` short link at once.

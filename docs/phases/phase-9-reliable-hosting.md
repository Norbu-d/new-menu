# Phase 9 — Reliable hosting & database backups

**Status:** IN PROGRESS (backup tools built and tested here; the steps left need Nidup)

## Goal
Guests never wait for the app to wake up, and no shop can lose its sales history, before any real shop
depends on it.

## Done
- `render.yaml` + `ops/render-start.mjs` -> test hosting on Render (app) and Neon (database), D-28.
- `src/db/tenant.ts` -> orders queue up to 20 s for a database connection (Prisma's default is 2 s),
  after a 20-order rush showed guests errors on a slow database.

- `ops/backup-neon.sh` -> encrypted dump through the direct address, counts from the same moment as the
  dump, off-site copy, alert ping. Refuses a pooled address or a missing off-site place.
- `.github/workflows/backup-neon.yml` -> runs it at 03:15 Bhutan time every night, with a restore check
  once a month. Built, never run on GitHub.
- `ops/restore-test.sh` -> picks the Postgres version from the file name; also restores Neon dumps.
- Tested on this computer: backup while orders were being written, restore, matching counts, and a
  deliberately wrong count refused. Used gpg and a stand-in for the off-site store, not the real services.

## Remaining
- [ ] Nidup: choose the off-site place, make the backup key, keep the private half off GitHub unless the
      monthly restore check should run there, and add the secrets named at the top of the workflow file.
- [ ] The workflow only runs on a schedule from the repository's default branch, which is `main` (the old
      app). Copy the workflow and `ops/` there or change the default branch, then run it once by hand.
- [ ] Restore that first real dump with `ops/restore-test.sh`; then monthly.
- [ ] Nidup: move the Render service off the free plan. Not confirmed as bought yet.
- [ ] Neon stays on the free plan for now (29 December 2026). Before real sales depend on it, get the nightly
      backup running: the free plan can go back only 6 hours.
- [ ] Look at Neon's usage every week. The free plan has 100 compute hours a month, about 13 hours a day at the
      smallest size. When they run out the database stops, and so do ordering and billing. Move to the paid plan
      once usage passes about 70, or before a second busy restaurant. Keep the maximum size at 0.25.
- [ ] Turn off the UptimeRobot keep-awake check once the app no longer sleeps, or keep it only as a
      "site is down" alert.
- [ ] Repeat the 20-order rush on the paid setup, in a demo shop, never in a client's shop.
- [ ] Before shop 5: decide the move to a server in Bhutan (D-02). The VPS path is ready, see
      `docs/phases/phase-7-deploy-backups.md`.

## Prices to budget (checked 27 December 2026, check again before paying)
- Render Starter: about USD 7 a month, does not sleep. https://render.com/pricing
- Neon Launch: pay for use, restore window up to 7 days; the free plan keeps 6 hours
  and one snapshot (checked 29 December 2026).
  https://neon.com/docs/introduction/plans

## Gotchas
- `ops/backup.sh` is for the Docker Compose database, `ops/backup-neon.sh` for Neon.
- Neon's restore window is not a full backup: it lives in the same Neon account. Keep the off-site copy.
- The dump tool must be at least the Neon project's Postgres version. The workflow installs version 18.
- A push to `rebuild-qr-ordering` restarts the live app. Push when no guests are ordering.
- The backup key and the database address are secrets: never in these files or in git.

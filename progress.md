# progress.md — QR Menu & Order Tracking SaaS (Bhutan)

**Goal:** Multi-tenant QR digital menu + order tracking for Bhutanese restaurants, where customers order with no login and owners can see revenue and spot skimming.

## Tech stack
- Node 20 + TypeScript, Fastify, Prisma (schema + migrations), PostgreSQL 16
- Customer menu: server-rendered HTML, no SPA framework, < 100 KB gzipped
- Staff/owner UI: PWA, offline queue via IndexedDB
- Live updates: SSE (not WebSocket), 10s polling fallback
- Hosting now: Render (app) + Neon (database), D-28. Later: single VPS, Docker Compose + Caddy
- Validation: zod. Money: `numeric(12,2)`. Times: `timestamptz`, day boundaries in `Asia/Thimphu`

## CURRENT STATE
- **Active phase:** 9 and 10. Everything that can be built is built and live.
- **Last completed:** release of phases 9 to 14 and the new look, live since 29 December 2026, 6:41 pm (commit 3453621). Paid Render and Neon Launch. Backup and restore test passed first. Live data unchanged: 1 shop, 6 orders, 41 menu items.
- Pickup is off for every restaurant until the super admin turns it on. How the release went and how to go back: `docs/release-2026-12-29.md`.
- **Second update, live since 29 December 2026, 7:12 pm (commit 9591999):** logo and Google search (phase 17), full screen for staff (16), order-ready notification (15). `PUBLIC_BASE_URL` is https://menuqrbhutan.com. Real phones are not tried yet.
- **Third update, live since 29 December 2026, 8:23 pm (commit e0a11ad):** phase 18, the operator's own password and a code once in 10 days on their own laptop. Backup and restore test passed first, live data unchanged.
- **Fourth update, live since 30 December 2026, 5:52 pm (commit 23476d8):** phase 19, two groups at one table get two bills. Backup and restore test passed first, live data unchanged. Not tried on real phones yet.
- **Fifth update, live since 30 December 2026, 6:49 pm (commit c42d534):** the ring after closing the tab and a notification with the restaurant's name (phase 15). No database change. Not tried on real phones yet.
- **Built, not live:** branch `clear-allow-question`, a full-screen notification question with an arrow to Chrome's Allow. Waits for Nidup's yes.
- **Built, not live:** branch `shared-payments`, one bill with several payments (phase 21). Waits for Nidup to try it.
- **NEXT ACTION:** Nidup sets an own admin password with the reset command and signs in (no sign-in yet), then adds the 3 new shops and prints their QR codes.
- **Blockers:**
  - Phase 9: nightly backups are not running yet. Nidup has to choose the off-site place and GitHub secrets. Neon runs Postgres 18, and this computer only has the 17 tools installed.
  - Phase 10: a restaurant with a phone, a tablet and a printer. Sheet: `docs/pilot-checklist.md`.
  - Before a shop issues tax invoices: an accountant confirms GST on the service charge (D-18).
  - Dzongkha "MENU" label and item names need a native speaker.
  - SECURITY: the legacy app's Telegram bot token is in git history and was shipped in its browser bundle (D-15). Revoke it in BotFather.
  - `npm audit`: 4 high advisories, all inside the Prisma 6 command-line tool, none in code that answers requests. The fix is the Prisma 7 upgrade; plan it as its own change.
  - VPS not purchased, only needed before shop 5: get a Ngultrum quote from nic.bt (D-02).
- **Dev setup:** `npm run db:up`, copy `.env.example` to `.env`, `npm run migrate`, `npm run db:app-role`, `npm run seed`, `npm run dev`. After `npm test`, re-run the seed: a test leaves the demo shop's GST flags off.
- **Deploy:** a push to `rebuild-qr-ordering` rebuilds and restarts the live app on Render. The VPS path is `ops/deploy.sh`.

## Phases
| # | Phase | Status | Detail file | Key files |
|---|---|---|---|---|
| 0 | Design & decisions | DONE | `docs/phases/phase-0-design.md` | `docs/decisions.md`, `docs/architecture.md` |
| 1 | Scaffold + schema & migrations | DONE | `docs/phases/phase-1-scaffold-schema.md` | `prisma/schema.prisma`, `prisma/seed.ts`, `src/server.ts` |
| 2 | Auth & tenancy | DONE | `docs/phases/phase-2-auth-tenancy.md` | `src/auth/*`, `src/db/tenant.ts` |
| 3 | Customer menu & ordering | DONE | `docs/phases/phase-3-customer-menu.md` | `src/menu/*`, `src/orders/create.ts` |
| 4 | Staff order board | DONE | `docs/phases/phase-4-staff-board.md` | `src/staff/*`, `src/events/sse.ts` |
| 5 | Sessions, billing & GST invoices | DONE | `docs/phases/phase-5-billing-gst.md` | `src/billing/*`, `src/invoices/serial.ts` |
| 6 | Owner dashboard & reconciliation | DONE | `docs/phases/phase-6-owner-dashboard.md` | `src/owner/*`, `src/reports/*` |
| 7 | Deployment & backups | DONE | `docs/phases/phase-7-deploy-backups.md` | `docker-compose.yml`, `Caddyfile`, `ops/backup.sh` |
| 8 | Lite tiers (menu-only + messenger) | DONE | `docs/phases/phase-8-lite-tiers.md` | `src/sink/*` |
| 9 | Reliable hosting & database backups | IN PROGRESS (Nidup) | `docs/phases/phase-9-reliable-hosting.md` | `render.yaml`, `ops/backup-neon.sh`, `ops/restore-test.sh` |
| 10 | Pilot in one restaurant (phone, tablet, printer) | READY TO START (Nidup) | `docs/phases/phase-10-pilot.md` | `docs/pilot-checklist.md`, `docs/onboarding.md` |
| 11 | Super admin page | BUILT on `release-all`, not live | `docs/phases/phase-11-super-admin.md` | `src/admin/*`, `public/admin/*` |
| 12 | Counter sales & stock | BUILT on `release-all`, not live | `docs/phases/phase-12-counter-stock.md` | `src/staff/counter.ts`, `src/orders/stock.ts` |
| 13 | Pickup orders (no waiter) | BUILT on `release-all`, not live | `docs/phases/phase-13-pickup.md` | `src/pickup/*`, `public/staff/pickup.js` |
| 14 | Admin switches and stronger login | BUILT on `release-all`, not live | `docs/phases/phase-14-admin-security.md` | `src/admin/*`, `public/admin/*` |
| 15 | "Order ready" notification | BUILT on `order-ready-notification`, not live | `docs/phases/phase-15-ready-notification.md` | `src/pickup/push.ts`, `src/pickup/push-routes.ts` |

| 19 | Two groups at one table, two bills | LIVE since 30 December 2026 | `docs/phases/phase-19-two-bills.md` | `src/orders/tableBill.ts`, `src/billing/split.ts` |
| 20 | Phone orders | BUILT on `phone-orders`, not live | `docs/phases/phase-20-phone-orders.md` | `src/phone/*`, `public/staff/phone.js` |
| 21 | One bill, several payments | BUILT on `shared-payments`, not live | `docs/phases/phase-21-shared-payments.md` | `src/billing/payments.ts` |
| 23 | Drinks first, food later | BUILT on `drinks-first`, not live | `docs/phases/phase-23-drinks-first.md` | `src/orders/drinksFirst.ts` |
| 25 | Close the shop: QR codes off until staff open again | BUILT on `close-shop`, not live | `docs/phases/phase-25-close-shop.md` | `src/menu/closed.ts`, `src/staff/shop.ts` |

## Conventions
- **Validation:** zod schemas at every route boundary; parse, never trust. One schema file per module.
- **Errors:** throw typed `AppError(code, httpStatus, message)`; one Fastify error handler returns `{ error: { code, message } }`. Never leak SQL or stack traces.
- **Auth:** `shop_id` ALWAYS comes from the verified token, NEVER from body, query or header. Any handler reading `shop_id` from client input is a bug.
- **Tenancy:** every table has `shop_id`; every unique constraint includes `shop_id`; foreign keys are composite `(shop_id, id)`.
- **Status model:** fulfillment (`pending|preparing|served|cancelled`) and settlement (`unpaid|paid` + method) are SEPARATE. Never merge them into one enum.
- **Money on orders:** `order_items` stores `price_snapshot` and `gst_rate_snapshot` at order time. Menu price changes must never alter past revenue.
- **Migrations:** Prisma Migrate only, forward-only, one concern per migration. Take a DB dump before every production migration.
- **Logging:** structured JSON, always include `shop_id` and `request_id`, never log tokens or PINs.

## Rules for the next AI
1. Read this file, then ONLY the active phase file and the files it names. Never read the whole repo.
2. Do the NEXT ACTION above. If it is already done, update CURRENT STATE before starting anything else.
3. Keep this file under 100 lines. Keep each phase file under 80 lines. No code in either — file paths and one-line descriptions only.
4. One source of truth: phase detail lives in the phase file, never duplicated here. Status lives here, never duplicated there.
5. Do not add payment processing. Recording *how* a bill was settled is bookkeeping; taking the money needs an RMA licence. See `docs/decisions.md` D-01.
6. Do not add a frontend framework to the customer menu. The < 100 KB budget is a product requirement, not a preference — mobile data in Bhutan is expensive.
7. When a phase finishes: mark it DONE here, set the next one IN PROGRESS, and move its finished items into the phase file's Done section.

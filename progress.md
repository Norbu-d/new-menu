# progress.md — QR Menu & Order Tracking SaaS (Bhutan)

**Goal:** Multi-tenant QR digital menu + order tracking for Bhutanese restaurants, where customers order with no login and owners can see revenue and spot skimming.

## Tech stack
- Node 20 + TypeScript, Fastify, Prisma (schema + migrations), PostgreSQL 16
- Customer menu: server-rendered HTML, no SPA framework, < 100 KB gzipped
- Staff/owner UI: PWA, offline queue via IndexedDB
- Live updates: SSE (not WebSocket), 10s polling fallback
- Deploy: single VPS, Docker Compose + Caddy (auto HTTPS)
- Validation: zod. Money: `numeric(12,2)`. Times: `timestamptz`, day boundaries in `Asia/Thimphu`

## CURRENT STATE
- **Active phase:** none in code. All phases 0-8 built; go-live items below.
- **Last completed (after phase 8):** white "Sport" redesign of all three UIs; self-hosted, credited dish photos (`public/dishes`, `src/menu/photos.ts`, credits at /credits); 41-dish demo menu; operator onboarding command `npm run new-shop` (one shop or a batch from spreadsheets, see `docs/onboarding.md`, code `src/onboard/`); owner Settings can change their password and the staff PIN (`src/owner/account.ts`). Bills close as cash, online (with the bank app: mBoB, BNB mPay, T Bank, DK Bank, BDBL, Druk PNB) or other, and Today splits online takings by bank (D-21, `src/billing/paymentApps.ts`). Owner login pauses after repeated wrong passwords (D-22, `src/auth/loginLimit.ts`). Public landing page at / in the same style, with an animated order demo (`public/site/`, `src/site/index.ts`; contact +975 17301606, plans have no prices yet). Cancellations: staff or owner take one dish off an order (D-23, `src/staff/lines.ts`, migration `order_item_removals`); owner can cancel a served order, take a dish off it, or refund a paid bill from Orders; guests cancel their own order until it is accepted (D-25, `src/orders/status.ts`). Kitchen board rebuilt after a 20-order rush test: New beside Cooking, to-cook strip, quieter alarm (D-24, `public/staff/`). Owners upload a logo, a cover photo and dish photos, and add dish descriptions (D-26, `src/media/images.ts`, migration `owner_photos`); the add-dish form takes a photo too. Test hosting prepared: Render (app, `render.yaml`, `ops/render-start.mjs`) + Neon (database), D-28. Guest menu turns like a book, one section per page, with a one-time swipe hint (D-27, `src/menu/bookScript.ts`). 153 tests green. Every flow was clicked through in headless Edge (customer order, staff accept/serve/pay, owner tables/menu/today/settings). Branch `rebuild-qr-ordering`.
- **Dev setup:** `npm run db:up`, copy `.env.example` to `.env`, `npm run migrate`, `npm run db:app-role`, `npm run seed`, `npm run dev`. Deploy: `ops/deploy.sh` (see `docs/phases/phase-7-deploy-backups.md`). After `npm test`, the demo shop's GST flags are left off by a test: reset them or re-run the seed.
- **NEXT ACTION:** Pilot on real hardware in one restaurant: a real phone scanning a printed QR, the staff tablet surviving a Wi-Fi drop (offline queue), QR sheet on a real printer, thermal receipt if used.
- **Not built yet:** an operator screen to see all shops and reset a forgotten owner password or staff PIN; counter sales and stock for fridge drinks and shelf snacks. Bank names on the staff tablet still to be confirmed with a pilot shop.
- **Blockers:**
  - Confirm with an accountant: GST on the service charge (D-18). Dzongkha "MENU" label and item names need a native speaker.
  - `npm audit`: 4 high advisories, all inside the Prisma 6 command-line tool (migrations and code generation), none in code that answers requests. Fixing means the Prisma 7 upgrade; plan it as its own change.
  - SECURITY: the legacy app's Telegram bot token is in git history (removed from the current files) and was shipped in its browser bundle (`legacy/`, D-15). Revoke it in BotFather; the new sink keeps tokens server-side.
  - VPS not yet purchased. Need a Ngultrum quote from nic.bt before committing to a host — see `docs/decisions.md` D-02.
  - Order-sink messenger for the lite tier unconfirmed (Telegram vs WhatsApp). Must ask the first 3 pilot shops which app is always open on the counter phone. Telegram is built; this only decides whether a WhatsApp adapter is needed.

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

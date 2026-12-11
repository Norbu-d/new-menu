# Architecture

## Shape
One Fastify process, one Postgres database, all shops (multi-tenant by `shop_id`).
Customer menu is server-rendered from the same origin as the API — not a separate static host,
so a shop stays usable when Bhutan's international link drops. See `docs/decisions.md` D-02.

## Folder structure (target)
```
prisma/          schema.prisma, migrations/, seed.ts
src/
  server.ts      Fastify bootstrap, plugin + route registration
  config.ts      env parsing (zod), fails fast on missing vars
  db/
    client.ts    Prisma client singleton
    tenant.ts    withTenant(shopId, fn) -> $transaction + SET LOCAL app.shop_id
  auth/          hash.ts (argon2id + sha256), tokens.ts (HS256 access), sessions.ts (refresh rotation)
    owner.ts     email + argon2id password login
    pin.ts       staff PIN verify, bound to a registered device
    device.ts    device registration, revocation, refresh-token rotation
    guard.ts     preHandler hooks: requireOwner, requireStaff
  menu/
    public.ts    GET /m/:slug/t/:token  -> rendered menu + open session total
    render.ts    HTML template, inline critical CSS, no framework
  orders/
    create.ts    POST customer order -> opens or joins a table_session
    status.ts    GET /order/:publicId  -> customer status page
  staff/
    board.ts     state machine + GET /staff/snapshot; snapshot.ts builds the board payload
    ui.ts        serves public/staff (PWA shell: app.js, sw.js, manifest)
    menu.ts      availability toggle
  billing/
    session.ts   close session, compute subtotal/GST/total, mark settled
  invoices/
    serial.ts    gapless per-shop invoice serial (counter row, FOR UPDATE)
    render.ts    80mm thermal + A5 PDF bill, "TAX INVOICE" when gst_registered
  owner/
    dashboard.ts revenue by day/month, top items, cancellation metrics
    orders.ts, menu.ts, tables.ts, settings.ts  history (cursor), menu CRUD, QR codes, shop settings
  reports/
    reconcile.ts served revenue vs cash declared vs bank credited -> one variance (D-19)
    fraud.ts     post-accept cancellations per staff/device/hour, near-close
    period.ts    business-day ranges (Asia/Thimphu + cutoff)
  events/
    sse.ts       per-shop SSE channel; full snapshot on connect/reconnect
  sink/
    index.ts     OrderSink interface + adapter registry (lite tiers); types.ts shared types
    telegram.ts  adapter: one platform bot, token in server config only
    forward.ts   validate + price server-side, forward, in-memory idempotency; owner test message
  tiers/
    gate.ts      onRoute hook: requireFullTier on every /owner, /staff route not allow-listed
  lib/
    errors.ts    AppError + central handler
    ratelimit.ts per table-token + device cookie (NOT per IP)
tests/           node:test suites (npm test), fixtures via the owner role
docs/            this folder
ops/             deploy.sh, backup.sh, restore-test.sh, set-app-role-password.mjs, set-tier.mjs
Dockerfile, docker-compose.yml, Caddyfile
```

## How modules connect
- **Customer path:** `menu/public.ts` validates the table token, finds or opens a `table_session`,
  renders via `menu/render.ts`. Order POST goes to `orders/create.ts`, which writes `orders` +
  `order_items` with price/GST snapshots, appends to `order_events`, then publishes to `events/sse.ts`.
- **Staff path:** `auth/guard.ts` puts `shop_id` on the request from the token. `staff/board.ts`
  subscribes to `events/sse.ts` and writes status transitions, each one appending an `order_events` row.
- **Settlement path:** `billing/session.ts` closes the session, calls `invoices/serial.ts` for a serial,
  renders through `invoices/render.ts`. Fulfillment and settlement are separate columns.
- **Owner path:** `owner/dashboard.ts` and `reports/reconcile.ts` read only `status = served` orders for
  revenue, and read `order_events` for the cancellation/fraud metrics.
- **Tiers (D-20):** `shops.tier`. menu_only renders without a cart and refuses order POSTs; sink
  sends order POSTs to `sink/forward.ts` (nothing stored, no session); full is everything above.
  `tiers/gate.ts`: every /owner, /staff route is full-only unless allow-listed (menu, tables, shop, UI).
- **Every DB call** for shop data goes through `db/tenant.ts` so RLS sees the right `app.shop_id`.
  A query that bypasses it is a tenancy bug.

## Request boundary
`config.ts` -> Caddy (TLS) -> Fastify -> zod parse -> guard (sets shop_id) -> handler -> `withTenant` -> Postgres (RLS).

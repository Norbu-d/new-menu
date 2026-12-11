# Phase 1 — Scaffold + Postgres schema & migrations

**Status:** DONE

## Goal
A running Fastify server, a complete Prisma schema with every tenancy and GST field in place, a first
migration, and a realistic Bhutanese demo shop seeded so the demo video has credible data.

## Done
- Old React app moved to `legacy/` (D-15). Dev Postgres 16 via `docker-compose.dev.yml` on port 5433.
- `package.json`, `tsconfig.json`, `.env.example` -> scripts dev, build, start, typecheck, migrate, seed, db:up.
- `src/config.ts` -> zod env parse; exits listing bad var names (never values).
- `src/lib/errors.ts` -> AppError + central handler + 404 handler, `{ error: { code, message } }`.
- `src/server.ts` -> Fastify bootstrap, request_id, log redaction, `GET /health` (checks DB).
- `src/db/client.ts` -> Prisma singleton.
- `prisma/schema.prisma` -> 11 models + `payments`, composite `(shop_id, id)` FKs, Decimal money (D-16).
- `prisma/migrations/*_init` -> first migration, applied.
- `prisma/seed.ts` -> re-runnable demo shop: 11 items, 8 tables (T1..T8), owner, 1 staff PIN.
- Verified: typecheck, build, `/health` 200 with DB, bad env fails fast, seed re-run does not duplicate.

## Remaining
- (none)

## Follow-ups found during this phase
- `name_dzongkha` left empty in the seed: fill from a native speaker, do not guess.
- "One open session per table" needs a partial unique index Prisma cannot express: add as raw SQL in
  Phase 3 with the open-or-join logic.

## Models to create in prisma/schema.prisma
1. `shops` — id, name, slug, tin, gst_registered, prices_include_gst, gst_rate, invoice_prefix,
   business_day_cutoff, status (trial|active|suspended), created_at
2. `users` — id, shop_id, role (owner|worker), email (owner only), password_hash, pin_hash, name, active
3. `devices` — id, shop_id, label, device_secret_hash, last_seen_at, revoked_at
4. `tables` — id, shop_id, label, token, token_version, active
5. `menu_items` — id, shop_id, name, name_dzongkha, price, category, sort_order, is_veg, tax_code,
   is_exempt, available, deleted_at
6. `table_sessions` — id, shop_id, table_id, status (open|paid|void), opened_at, closed_at, paid_at,
   payment_method, subtotal, gst_total, service_charge, rounding, total, invoice_serial, closed_by
7. `orders` — id, public_id, shop_id, session_id, table_id, status (pending|preparing|served|cancelled),
   short_code, created_at, accepted_at, completed_at
8. `order_items` — id, shop_id, order_id, item_id, name_snapshot, price_snapshot, gst_rate_snapshot,
   gst_amount, qty, note
9. `order_events` — id, shop_id, order_id, from_status, to_status, actor_user_id, device_id, reason, created_at
10. `invoice_counters` — shop_id (pk), next_serial
11. `subscriptions` — id, shop_id, plan, status, period_end, amount  (+ `payments` rows can live here
    as a second model if needed: shop_id, amount, method, reference, received_at, recorded_by)

## Gotchas
- Every unique constraint must include `shop_id` — menu item name, table label, invoice serial.
- Foreign keys are composite `(shop_id, id)`; Prisma needs explicit `@@unique([shop_id, id])` on the
  parent before a composite relation will compile. Do this while writing the schema, not after.
- Money is `Decimal @db.Decimal(12,2)`. Never Float — rounding errors become revenue disputes.
- All timestamps `DateTime @db.Timestamptz(6)`. Day boundaries are computed in `Asia/Thimphu` at query
  time, not stored as local time.
- `short_code` on orders is the human-sayable number staff shout (e.g. A14), not the UUID.
- Do not add RLS policies in this phase — they land in Phase 2 with `withTenant`.

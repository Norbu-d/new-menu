# Phase 8 — Lite tiers (menu-only + messenger)

**Status:** DONE in code; the messenger choice per pilot shop is still open (see Remaining)

## Goal
Two zero-cost-to-the-shop tiers that exist to get the first clients in the door, not to be the product.

## Done
- Migration `shop_tier` -> `shops.tier` (menu_only | sink | full, default full so existing shops are
  unchanged), `sink_kind` (telegram), `sink_target` (chat id). No secret is stored.
- `src/tiers/gate.ts` -> allow-list gate in an `onRoute` hook: every /owner and /staff route is
  full-only unless it is a UI shell, menu, tables/QR or shop settings. A gated route without an auth
  guard fails at boot. Lite shops get 403 `UPGRADE_REQUIRED`.
- `src/sink/index.ts` -> `OrderSink` (one method) + adapter registry; `types.ts` shared types.
- `src/sink/telegram.ts` -> one platform bot, `TELEGRAM_BOT_TOKEN` in server env only; HTML-escaped
  message; transport errors are dropped so the token (in the URL) can never reach a log or response.
- `src/sink/forward.ts` -> validates items with the same `loadOrderable` as the full tier, prices from
  the DB, forwards, in-memory 15-minute idempotency on `client_ref` (in-flight duplicates share one
  send; a failed send is forgotten so a retry really retries). Owner "send test message".
- Menu-only: menu renders with no cart, no script, "Please order with the staff"; order POST is
  refused server-side (`ORDERING_DISABLED`), not just hidden.
- Sink: same cart; customer lands back on the menu with "Order XXXX sent to the counter".
- Owner UI: upgrade panel on report views listing what Full adds (the gap is the pitch); Settings
  shows the plan and, for sink shops, chat id + test button. Staff PWA shows a plan notice, not errors.
- `ops/set-tier.mjs` -> operator sets a shop's tier; the owner API cannot.
- Tests: `tests/tiers.test.ts` (14), 116 total green.

## Remaining
- [ ] Decide the messenger with the first 3 pilot shops: ask which app is always open on the counter
      phone. **This is a blocker for the tier, not an implementation detail** (see D-13). Telegram is
      built; WhatsApp would be a second adapter behind the same interface.
- [ ] Create the platform bot in @BotFather (a NEW one: the legacy token is leaked, D-15), put its
      token in `.env.production`, test with one shop's group via Settings > Send test message.
- [ ] Owner-facing how-to for finding a group chat id (a one-page guide; not code).

## Gotchas
- **"No DB" does not mean "no backend".** If the browser calls the Telegram API directly, the bot token
  is in public JavaScript and anyone can read it, take over the bot, or flood the shop. The token stays
  server-side behind a small stateless endpoint. This is the easiest thing in the project to get wrong.
- WhatsApp is not a drop-in swap for Telegram: its business API needs Meta approval and charges per
  message. Only the interface makes them interchangeable, not the economics.
- The sink tier delivers none of the anti-skimming pitch. Treat it as the funnel and do not let it
  become a free product supported forever.
- Sink idempotency is per process. Run one app container (the compose file does); a second replica
  would need a shared store before it could dedupe.
- Moving a shop down from full keeps its stored orders and invoices; they reappear if it returns.

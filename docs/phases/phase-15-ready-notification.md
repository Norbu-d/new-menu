# Phase 15 - Notification when the order is ready

**Status:** BUILT on the local branch `order-ready-notification`, on top of `release-all`. Not part of the release.
**Goal:** a guest who is in another app still learns that the food is ready. Decision: D-35.

## Done
- [x] After an order, the page asks: "Get a notification when it is ready?" Yes or No thanks.
- [x] Ready and Call again send it. Staff never wait for it. One more try after a short failure.
- [x] A phone that said yes before is not asked again on its next order.
- [x] Tables get the same where the ring is on. A shop with neither feature has nothing of it on its pages.
- [x] iPhone: only a short message to keep the page open. Browsers without support show nothing.
- [x] The phone's address is deleted when the order is paid, collected, served or cancelled.

## Files
- `src/pickup/push.ts` -> key, encryption, sending, the card and its script.
- `src/pickup/push-routes.ts` -> saving a phone, the service worker, icons.
- `prisma/migrations/20261230090000_order_pushes/` -> one more table and trigger. No new Render setting.
- `tests/push.test.ts` -> 7 tests.

## Checked
- Real messages through Google's push service to Chrome on this computer: shown after 1 to 7 seconds with the
  order page closed. A second call replaces the first notification.

## Remaining
- [ ] Nidup tries it on a real Android phone. Never tried on one yet.

## Gotchas
- Needs https. For a test over Wi-Fi, Chrome on the phone needs the flag "Insecure origins treated as secure".
- Battery saving, Do Not Disturb or a blocked permission can delay or hide a notification. The counter screen
  stays the backup.
- Only the push services of real browsers are accepted as addresses (`isPushService`). A new browser maker
  must be added there.

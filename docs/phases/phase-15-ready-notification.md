# Phase 15 - Notification when the order is ready

**Status:** first version live since 29 December 2026. Second version live since 30 December 2026, 6:49 pm (commit c42d534).
**Goal:** a guest who is in another app still learns that the food is ready. Decision: D-35.

## Done
- [x] After an order, the page asks: "Get a notification when it is ready?" Yes or No thanks.
- [x] Ready and Call again send it. Staff never wait for it. One more try after a short failure.
- [x] A phone that said yes before is not asked again on its next order.
- [x] Tables get the same where the ring is on. A shop with neither feature has nothing of it on its pages.
- [x] iPhone: only a short message to keep the page open. Browsers without support show nothing.
- [x] The phone's address is deleted when the order is paid, collected, served or cancelled.

## Second version (30 December 2026, after Nidup tried it)
- [x] Closed the tab and scanned again: the phone still knows its waiting order for 12 hours and goes back to it when called.
- [x] A reopened page may not make sound until one tap (browser rule). The green screen now says so; any tap starts the ring.
- [x] One tap on "Turn on the ring" also asks for the notification. The separate question was easy to miss.
- [x] The notification says "<restaurant>: your order is ready".
- [x] Says what to do when notifications are blocked, or the page is open inside another app instead of Chrome.
- [x] iPhone: the same notification works after Share, Add to Home Screen. An ordinary iPhone tab cannot have it (Apple's rule).

## Third version: the Allow question is easy to see (branch `clear-allow-question`, not live)
- Cause: Chrome 155 and later on Android asks with a small white bar under the web address that closes by itself
  (https://developer.chrome.com/blog/notification-prompts-android). We cannot change that bar.
- [x] A full-screen question after ordering. While the bar shows, the page is dark with an arrow up to it.
- [x] Missed: "Show it again", then the way through Chrome's site settings. Blocked: that way at once.
- [x] Allowed later in the settings: the page notices and signs up by itself.
- [ ] Try on a real Android: does the arrow point at Chrome's bar?

## Files
- `src/pickup/push.ts` -> key, encryption, sending, the card and its script.
- `src/pickup/push-routes.ts` -> saving a phone, the service worker, icons.
- `prisma/migrations/20261230090000_order_pushes/` -> one more table and trigger. No new Render setting.
- `tests/push.test.ts` -> 7 tests.

## Checked
- Real messages through Google's push service to Chrome on this computer: shown after 1 to 7 seconds with the
  order page closed. A second call replaces the first notification.

## Remaining
- [ ] Nidup tries the second version on a real Android phone and a real iPhone (also from the Home Screen icon).

## Gotchas
- Testing on this computer: Windows notifications for Chrome are off, so nothing shows although it arrives.
- Needs https. For a test over Wi-Fi, Chrome on the phone needs the flag "Insecure origins treated as secure".
- Battery saving, Do Not Disturb or a blocked permission can delay or hide a notification. The counter screen
  stays the backup.
- Only the push services of real browsers are accepted as addresses (`isPushService`). A new browser maker
  must be added there.

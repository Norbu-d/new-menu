# Phase 16: Full screen for staff

**Status:** built on the local branch `staff-full-screen`, from release commit 929a46e. Not live. Waits for Nidup to try it on an Android phone.

**Why:** on Nidup's Android phone, Chrome's address bar and bottom toolbar took space on the order board.

## Done
- Full-screen button in the board's top bar, also on the PIN page. The same button, or Android's back, leaves it.
- After a receipt or another app ended full screen, the next tap on the board brings it back.
- PNG icons in the manifest, so Android can install the board as an app without Chrome's bars.
- "Install as an app" button on the PIN page. Chrome offers this only over https, so not on the Wi-Fi demo.
- iPhone: a page cannot go full screen there. The button explains Add to Home Screen instead.

## Kept on purpose
- The page does not ask to draw under the camera notch or the phone's own bars, so the browser keeps the board clear of them.
- Guest, owner and admin pages are unchanged.

## Files
`public/staff/app.js`, `public/staff/index.html`, `public/staff/app.css`, `public/staff/manifest.webmanifest`, `src/staff/ui.ts`, `src/lib/static.ts`, `src/tiers/gate.ts`

## Left
- Try it on a real Android phone, then on the live https address to install it.

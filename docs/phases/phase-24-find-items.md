# Phase 24: find items quickly on the guest menu

Status: built on branch `find-items`, from 3183a59. Not live. Waits for Nidup's yes. No database change.

- `src/menu/picker.ts`: section pictures, Food and Drinks sides, the "Sections" button.
- `src/menu/sizes.ts`: puts sizes of one dish on one card.
- `src/menu/drinks.ts`: shared with the drinks-first branch; take that branch's version when merging.
- `src/menu/render.ts`, `src/menu/bookScript.ts`: cards, rows, and opening a section from the picker.
- `src/media/images.ts`: a 160 px copy for the round pictures.
- Shows on every menu with two sections or more, so all shops look the same.
- Merging with drinks-first: `data-k` goes on the element that carries `data-id` (the size row, not the card).

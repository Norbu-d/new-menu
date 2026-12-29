# Phase 17 - Logo and Google search

Branch `logo-and-seo` in `D:\Clients\new-menu-logo`, on top of 3453621. Local, waiting for Nidup.

## Done
- `public/site/` -> the logo redrawn as vector (`logo.svg` stacked, `logo-wide.svg` for headers, `mark.svg` house only),
  tab icons (`icon.svg`, `icon-96.png`, `favicon.ico`, `apple-touch-icon.png`), `share.png` for shared links.
  Small icons keep the house with only the fork and spoon: the QR squares blur below about 40 px.
- `src/site/index.ts` -> robots.txt, sitemap.xml, favicon, and a noindex header on every address outside `SEARCHABLE`.
- `public/site/index.html` -> title, description, canonical, share tags, structured data. `{{base}}` becomes PUBLIC_BASE_URL.
- Owner login, owner sidebar and staff header show the logo. Guest menus keep the restaurant's own logo.
- robots.txt blocks nothing on purpose: a crawler must open a private page to see its noindex header.

## When it goes live
1. PUBLIC_BASE_URL must be https://menuqrbhutan.com first, or Google is told the old address is the main one.
2. Nidup adds the domain in Google Search Console and submits /sitemap.xml.
3. If `staff-full-screen` is merged too: its PNG staff icons show the old drawing; remake them from
   `public/staff/icon.svg`, and give `CACHE` in `public/staff/sw.js` a new number.

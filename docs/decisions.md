# Decisions

**D-01 — No payment processing.** Chose "cashier records method (cash / mBoB / other)" over taking
payments in-app. Under the Payment and Settlement Systems Rules 2018 nobody may provide payment
services in Bhutan without an RMA licence; recording how a bill was settled is bookkeeping, not
payment. Also keeps the app light. Do not revisit without a licence.

**D-02 — Serve the customer menu from the app origin, not Vercel/Netlify.** Both of Bhutan's
international gateways run through the Siliguri corridor and the whole country can go offline;
a foreign-hosted frontend dies in exactly the outage where the shop's own wifi still works.
Same-origin also removes a CORS surface. Foreign VPS is accepted for the pilot only — move into
Bhutan (nic.bt or Thimphu TechPark) before shop #5. AWS was rejected as the "later" target: no
Bhutan region, so it costs more without fixing the gateway problem.

**D-03 — Table sessions, not standalone orders.** Restaurants bill by table, not by order. A table
ordering three rounds must become one bill. Chose `table_sessions` + `orders.session_id` over
per-order billing; settlement and invoice serial live on the session.

**D-04 — Fulfillment and settlement as separate columns.** Chose two axes over one status enum.
A single enum cannot represent "food served, not yet paid", which is the normal state of a
restaurant for most of the evening.

**D-05 — SSE over WebSocket.** Flow is server to client only. SSE reconnects by itself, survives more
proxies and flaky mobile networks, and needs no extra protocol. Cost: must disable response buffering
in Caddy for that route, and send a full snapshot on reconnect rather than deltas.

**D-06 — Rate limit per table token + device cookie, not per IP.** Most Bhutanese mobile traffic is
behind carrier NAT on B-Mobile and TashiCell, so one IP is many customers and a full café would trip
an IP limiter. IP stays as a weak signal only.

**D-07 — Staff auth is PIN + owner-registered device.** Chose this over email/password for staff: a
waiter will not type an email on a shared tablet. The PIN alone is not a credential — the device
binding is what makes it safe. Owner keeps a real argon2id password. Gives the owner a device
revocation list, which doubles as an anti-fraud feature.

**D-08 — Prisma for schema and migrations, raw SQL inside transactions for tenant queries.** Prisma's
pooling makes per-request `SET LOCAL app.shop_id` unreliable outside an interactive transaction, so
all tenant reads/writes go through `withTenant` in `src/db/tenant.ts` using `prisma.$transaction`.
Rejected: Prisma-only (RLS leaks between pooled requests), raw `pg` everywhere (loses migrations).

**D-09 — Composite `(shop_id, id)` foreign keys in addition to RLS.** Belt and braces: makes a
cross-tenant join impossible by construction rather than only by policy, and it still protects us if
a query ever escapes `withTenant`.

**D-10 — GST as a per-shop toggle, not a global assumption.** GST has been live in Bhutan at 5% since
1 Jan 2026 with a Nu 5 million registration threshold *per business*. Some pilot shops are above it,
some below. Chose `shops.gst_registered` + `prices_include_gst` over hardcoding tax. We do not need to
be GST-registered ourselves to issue a client's compliant invoice — unrelated obligations.

**D-11 — Gapless per-shop invoice serials via a counter row, not a Postgres sequence.** The GST Rules
2026 require serially numbered tax invoices; sequences leave gaps on rollback. Chose a counter row with
`SELECT ... FOR UPDATE` inside the closing transaction. Cancelling an issued invoice creates a credit
note; it never deletes or reuses a serial.

**D-12 — Server-rendered menu, no SPA framework.** Mobile data in Bhutan is expensive and the customer
is on 4G at a table. < 100 KB gzipped, system fonts, no web fonts, images lazy or absent in v1.
Treated as a product requirement, not a style preference.

**D-13 — Order sink behind an interface for the lite tiers.** Telegram bots are free and instant, but
WhatsApp looks more common for business contact in Bhutan and its API needs Meta approval plus
per-message fees. Chose one `OrderSink` interface with swappable adapters so the choice can be made per
shop after asking the pilot shops which app is always open on the counter phone.

**D-14 — Deferred until there are paying shops:** CSV menu upload (type menus manually — it is why
shops stay), multi-language UI, staff accounts beyond one shared PIN per shop, native apps,
customer accounts. Dzongkha item names kept in scope because the field is cheap and it signals trust.

**D-15 — Old React/Vite "Yummy Express" app moved to `legacy/`, not deleted.** The repo root held a
client-side menu that posted orders straight to Telegram with the bot token baked into the browser
bundle. Kept for reference until Phase 3 replaces it; its Netlify deploy needs base dir `legacy/`.

**D-16 — Prisma pinned to 6.x, snake_case field names.** Prisma 7+ requires driver adapters and a new
client generator; 6.x keeps the plain `$transaction` + `SET LOCAL` path D-08 relies on. Fields are
snake_case so Prisma, raw RLS SQL and these docs share one vocabulary.

**D-17 — Refresh tokens as rows in `auth_sessions`, rotated with reuse detection.** Device rows hold
one secret, but rotation needs a history to spot a replayed token. Each refresh creates a new row in the
same family; presenting a rotated token revokes the family. Owner login, the one lookup with no tenant
yet, goes through a narrow SECURITY DEFINER function instead of loosening RLS on `users`.

**D-18 — Issued bills are frozen; service charge is taxed (to confirm).** At close the full bill/tax
invoice is stored as JSON on the session (`bill_snapshot`); reprints and credit notes render from it,
so editing shop settings can never change an issued document. Stored `subtotal` is always net of GST,
so `subtotal + service_charge + gst_total + rounding = total` for both pricing modes; totals round to
the whole Ngultrum. ASSUMPTION to confirm with a Bhutanese accountant before go-live: a service charge
is part of the taxable consideration, so a registered shop charges GST on it.

**D-19 — One variance number = received minus served revenue.** Served revenue for a business day =
paid bills (net of credit notes issued that day) + served food still on open tables. Received = cash
declared at the counter (blind: staff never see the expected figure, one declaration per day) + the
bank/mBoB figure the owner types from the statement. Negative = money missing. Revenue reports read the
per-line `order_items.line_total` snapshot so a later pricing-mode change cannot rewrite history.

**D-20 — Lite tiers: one platform bot, nothing stored, gate by route list.** The sink tier uses ONE
Telegram bot owned by the platform (token in server env); a shop links it by adding the bot to its
counter group and saving the chat id. Per-shop bot tokens were rejected: secrets in the DB, and owners
pasting tokens is exactly how the legacy leak happened (D-15). Sink orders are priced server-side and
never stored, so idempotency is an in-memory 15-minute map (a restart can at worst duplicate one
message). Tier is set by the operator (`ops/set-tier.mjs`), never by the owner API. Full-tier-only
routes are everything under /owner and /staff not on a short allow-list, applied in an `onRoute` hook; a test pins the gated set, so a new report
route is gated by default rather than by remembering to.

**D-21 — "Online" is one payment method; the bank app is a detail.** Customers pay with whichever
bank app they have (mBoB, BNB mPay, T Bank, DK Bank, BDBL, Druk PNB), so a bill is closed as cash,
online or other, and an online bill also records the app (`table_sessions.payment_app`). Separate
enum values per bank were rejected: every new bank would need a migration. The app is still kept,
because an owner with accounts at two banks checks each statement separately; Today shows online
takings split by app. The old `mbob` value stays in the enum for history: past bills were moved to
online + mBoB, and a tablet still running the cached older board that sends `mbob` is mapped the
same way. Still no payment processing (D-01): staff confirm the transfer on the customer's screen.

**D-22 — Owner login pauses after repeated wrong passwords, counted in memory.** Staff PINs already
lock per device (D-07), but the owner login is open to the internet with no device behind it. After
10 wrong passwords for one email, or 20 from one address, within 15 minutes, login answers 429 until
the window ends; a correct password clears that email's count. Counted per email so a guesser who
changes address is still stopped, and per address so one address cannot spray many emails. A
lockout column in the database was rejected for now: the app is one process, and a stranger could
then lock an owner out for longer. Move the counts to Postgres or Redis if the app ever runs as
more than one process.

**D-23 — A dish can be taken off an order; the line is repriced and the removal is logged.**
Guests change their minds about one dish far more often than a whole order. Removing part of a line
lowers `order_items.qty` (adding to `removed_qty`) and recomputes its GST and total in the pricing
mode it was ordered under. Because of that, every bill, revenue and cash check that sums order lines
stays right with no change. Each removal is a row in the append-only `order_item_removals`, with the reason,
the stage (before accept, while cooking, after serving), who did it, and its value in money, so the
owner's Cancellations page still shows the value after the line reaches 0. The same rules apply as
for cancelling an order: a reason is always needed, staff may remove until served, only the owner after
serving, nobody once the bill is closed (a paid bill is refunded with a credit note). If every line
reaches 0 the order is cancelled with an `order_events` row whose reason starts "All items removed: ".
Reports skip those rows, because the removals are already counted. Removing a dish needs a
connection: it changes the bill, so it is not put on the offline queue like Accept and Served.

**D-24 — Kitchen board: New beside Cooking, a to-cook strip, a quieter alarm.** A 20-order test at
1280×800 showed only 2 whole tickets on screen, and the alarm beeped every 3 seconds until every
order was accepted. Cooks learn to ignore a sound like that. Now:
- New and Cooking sit side by side and share the width by how many tickets each holds. Done tickets
  sit behind a toggle.
- A strip adds up every dish still to cook.
- Tickets are smaller:
  - the table number is large and shows "2 of 3" when a table has several tickets;
  - drinks come last and in grey;
  - notes are highlighted yellow.
- The sound plays once per arriving order. If an order has waited 2 minutes, a reminder plays every 30
  seconds and a red banner names the table.

The same test now shows 8 whole tickets at 1280×800 and at 800×1280 (portrait). At 1024×600 it
shows 3 to 5, against 1 before.

**D-25 — Guests may cancel their own order until the kitchen accepts it.** The order status page
offers "Changed your mind?" while the order is still New and the bill is open. It is safe before
accept (nothing was cooked) and saves a trip to the counter. Once accepted, the guest is told to ask
the staff, so after-accept cancels stay with a named staff member and on the Cancellations page. The
request must come from the same site; holding the order link is enough, as for viewing it.

**D-26 — Owners upload their own logo, cover photo and dish photos; they are stored in Postgres.**
Guests choose by photo, and stock photos only cover dishes whose names match. Uploads go to the
`images` table (bytea), not to disk or a bucket, so they are in the normal database backup, follow
the shop's row-level security and need no second storage service. Owners send photos straight from
their phones, so every upload is decoded and re-encoded with sharp, never stored as sent:

- Output is WebP with all metadata removed (no GPS location from the camera), turned upright.
- Dish photos are cropped to 4:3, at most 720×540; covers to 2:1, at most 1280×640. A photo smaller
  than that is cropped at its own size, never enlarged. Logos keep their shape and transparency,
  inside 320×320.
- The browser shrinks the photo first (dish 1600 px, cover 2000 px, logo 800 px), so uploads over
  slow mobile data stay small. The server still takes up to 12 MB and 60 megapixels.
- A shop has at most one logo and one cover (a partial unique index). A replaced photo is deleted.
- Each photo has a new id, so its URL `/m/<shop>/img/<id>` is cached for a year as immutable.
- Dish photos below the first screen load lazily. With a cover and a logo the guest menu still showed
  its first dish in 0.8 s on slow 3G (93 KB, 4 requests).

Dishes also get an optional description of up to 200 characters.

**D-27 — The guest menu turns like a book, one section per page.** Long menus meant long scrolling, and
guests lost their place. Each section (Starters, Momo, Drinks...) is now a page: a sideways swipe, a
section chip or the buttons at the foot of the page turn it (`src/menu/bookScript.ts`).

- The whole menu stays in the HTML. Without JavaScript, and while searching, every section shows on one
  long page as before. "Veg only" skips pages with nothing left on them.
- The turn moves one sheet only as tall as the screen, using transform and opacity only, so the phone's
  graphics chip runs it. The next and previous pages' first photos are fetched and decoded ahead of
  time, so a turn does not stall while they unpack. With the processor slowed 4x the turn starts after
  one short frame (about 90 ms) and then runs without dropped frames.
- Guests who prefer reduced motion get an instant page change.
- A swiping hand shows on each page load for a guest's first four visits on that phone (counted in
  localStorage), because guests forget; a tap or a turn hides it for that visit.
- The turn folds the page toward its spine with a perspective that grows with the page width, so wide
  screens do not see the page swell toward them; `scrollbar-gutter: stable` stops sideways shifts.
- To keep the dishes in the first screen, the welcome banner is a slim strip and the table's bill on
  the menu page is one line (count and total) that unfolds on a tap. The total is never hidden.
- The browser's own swipe-back gesture is turned off on the menu, so a right swipe turns the page
  instead of leaving the menu.
- Menu-only shops get this script too (it carries no ordering code).

**D-28 — Test hosting: the app on Render, the database on Neon, nothing on Netlify.** For a short test
before the Bhutanese VPS. The guest menu is rendered by the server, and the owner and staff apps sign in
with a cookie tied to the server's own address, so the screens cannot live on a separate static host
such as Netlify without breaking sign-in. Render's own Postgres is not used: its owner role cannot
bypass row-level security, which the owner-login lookup functions need, and its free database is deleted
after 30 days. Neon's owner role has BYPASSRLS and CREATEROLE.

- `render.yaml` defines one free Docker web service in Singapore. Render generates the JWT, cookie and
  app-role secrets; the Neon connection string and the public address are typed in once.
- Render's free plan has no pre-deploy step, so `ops/render-start.mjs` checks the owner role's rights,
  runs `prisma migrate deploy`, enables qrmenu_app and then starts the server as qrmenu_app. It stops
  with a clear message on a database without BYPASSRLS.
- Render calls its health check path every few seconds, so it points at `/health/live`, which does not
  touch the database; otherwise Neon's compute never sleeps and its free 100 CU-hours run out mid-month.
  To stop the free service sleeping during the promotion month, an outside monitor (UptimeRobot) loads
  the home page, a static file, every 5 minutes. One always-on free service uses about 744 of Render's
  750 free hours a month.
- PUBLIC_BASE_URL must be a plain http(s) address with no path or login, or the app refuses to start.
  It goes into every QR code; a database URL pasted there once put the database password in them.
- Tested with the production image against an empty database whose owner is not a superuser (as on
  Neon): migrations, onboarding, owner login, a photo upload and the guest menu all worked.
- Free-plan limits: the service sleeps after 15 minutes idle and takes about a minute to wake. Neon's
  free plan has no point-in-time backups worth relying on. Not for real shops.

**D-29 — The super admin page is a separate login with few powers, built after the pilot.** Chose a small
page for the operator over more commands, because a lost owner login had no easy way back. Chose its own
login with a second step over an "admin" flag on an owner account, because the page reaches every shop.
Charts, extra settings and signing in as an owner are left out. One restaurant can run without it.

**D-30 — Order of the next work: hosting and backups, pilot, super admin, counter sales.** Chose reliability
first because real sales must not sit on free plans that sleep and keep only a few hours of history (D-28).
For the pilot, paid Render + Neon is recommended over moving to a VPS now, because it is already running; D-02 still
applies before shop 5. On 29 December 2026 Nidup chose to
start on Render + Neon and move to a server of their own later, with more capital and clients.

**D-31 — A counter sale is a normal bill on one hidden "Counter sale" table; stock counts are optional.**
Chose a hidden table over bills without a table, because serials, frozen receipts, credit notes and the
variance number (D-19) then work unchanged and there is no second path where money can go missing. The
table is never listed, printed or scannable. The service charge applies as on any bill, so one shop has one
rule. A sale needs a connection, like closing a bill. An empty stock count means not counted. A counted item
is lowered in the same transaction as its order and returned on a cancel; a hand-made "sold out" is kept.

**D-32 — Pausing a restaurant stops new business but lets staff finish.** Guests, the owner and new sales are
refused at once, also for people already signed in. Staff can still serve, print and close open bills,
because guests at a table have eaten and must be able to pay. Nothing is deleted.

**D-33 — Pickup is its own module beside tables, on one hidden table with many open bills.** Chose the same
app over a second one, so menu, stock, serials, receipts and the variance number (D-19) stay one system.
Chose new tables and an own folder over new fields on orders, so a shop without pickup is untouched. Only the
operator turns it on. A name is taken while its order is waiting or cooking and is free after payment and
collection; a taken name is refused and the next free one offered. Payment is recorded at pickup, or first
where the shop chooses so. "Ready" is a call beside the order, not a new status. The ring is a web page, so
it cannot promise to wake a locked phone; the counter screen is the backup.

**D-34 - Pickup and the table ring are the operator's switches, and the operator's code is checked in the
database.** Chose switches on the super admin page over an owner setting, because Nidup decides who gets the
feature. Off stops new orders and lets open ones finish, as with a pause (D-32), over refusing while orders
are open, because a busy shop would never reach that moment. Chose checking the authenticator code in the
database over the app, because the app role could read its secret and open a session by itself. Chose asking
for a new code before changes over shorter sessions: a stolen open session can then look but not change.

**D-35 - "Order ready" notifications with standard web push, in our own code.** A page cannot ring while the
guest is in another app, so the guest may allow a notification on the order page. Chose about 60 lines on
Node's own crypto over the web-push package, checked against the example in RFC 8291, to add no dependency.
Chose a signing key made from JWT_SECRET over a new Render variable; changing that secret only means phones
sign up again. The phone's address is kept only while its order is open, and a database trigger deletes it.
The message holds no name and no order number. Asked only after a tap on our own button. iPhones allow this
only for a site on the Home Screen, so there the page says to stay open (accepted by Nidup, 28 December 2026).
Since 30 December 2026 the message also holds the restaurant's name, so guests know who is calling, and an
iPhone page explains the Home Screen way.

**D-36 - The operator may choose their password, and their own laptop asks for the code once in 10 days.**
Nidup found the made-up password and a code at every sign-in too much, and chose this on 29 December 2026: first every 30 days, then every 10.
Any other browser still needs the code each time. The database keeps the list of trusted laptops, so the app
alone cannot open a session without a code. On a trusted laptop a change asks for the password instead of a
code. Cost: someone with that laptop, unlocked, and the password gets in. So a new password, a reset or one
button makes every laptop ask again, and the 10 days never extend by themselves.

**D-37 - A table may have two open bills: one current, earlier ones set aside until paid.** Nidup saw that new
guests who order before the last guests pay land on their bill. The app cannot see who sits at a table, so
staff can say it ("Guests left the table"), a phone that is new to an unpaid bill is asked, and staff can move
an order to another bill afterwards. Chose asking over always joining (wrong bill) or always splitting
(friends would get many bills). Both answers look the same on the phone, so nobody is steered to the wrong
one. A phone that already ordered is never asked. Moving keeps prices and dishes; an emptied bill is closed.

**D-38 - An order taken on the phone waits in its own table and becomes an order when staff start it.** Clients
asked Nidup how to handle guests who call ahead (1 January 2027). Chose a separate `phone_orders` row over an
order with a future time, because revenue, stock, order numbers, bills and the cancellation report then need no
new rule, and an older version of the app ignores what waits. Price and stock count when cooking starts. The
board itself rings at `ring_at`, so no server timer is needed, but a tablet must be open, as for every order.
Started, it is a pickup order (D-33) in the caller's name. Guests who eat in get a table on arrival: the order
moves to that table's bill with the same question as D-37 when the table already has one. It is the operator's switch
(D-34), off for every shop. Phone numbers are erased 30 days after the order ends. Advance payments are only a
note for now, because a bill takes one payment.

**D-39 - One bill can take several payments.** Clients asked Nidup about guests who pay half in cash and half
online, and friends who each pay their own way (1 January 2027). Chose payments added to one bill until nothing is
left over several bills, because the guest gets one receipt and one invoice number, and staff can type any share.
Splitting by dish was offered and left out: more taps for the same result. Rows in `bill_payments` exist only for
a bill paid in parts; its own method is then "other" unless every part was paid the same way, so an older version of
the app still counts the full amount. A payment taken off stays on record, marked with who and when. The last
payment closes the bill. Payment starts once everything is served, like before. Counter sales and pickup still take
one payment, and advance money for phone orders is still a note (D-38).

**D-41 - Drinks first: the food becomes its own order on the same bill and waits.** Restaurant owners asked for it
(1 January 2027), because some guests want to drink first and eat later. Chose two orders over serving one order
dish by dish, because drinks are then accepted, served, called and printed by themselves, and bills, stock, revenue
and the cancellation report need no new rule. The food stays `pending` with `food_held_at` set, so D-04 holds and an
older version of the app shows it as a normal new order. The guest chooses in the cart and starts the food from
their phone; staff can do both for a guest who just says it. Only before the order is accepted: food taken off
after that could be cancelled without the owner seeing it as a cancel after accepting. Payment still waits until
everything is served or cancelled. What is a drink goes by the section's name (`src/menu/drinks.ts`), and the
owner's settings show how each section was read. The owner switches it on; off for every shop.

**D-42 - Every section is shown as a picture above the first page, and sizes share one card.** Nidup scanned a
113-item menu as a guest and had to swipe through 16 food sections to reach the drinks (1 January 2027). Chose a
picker of round pictures over only a better tab bar, because a guest can choose only from what is on screen. It
shows on every menu with two sections or more, with a Food and a Drinks side where a menu has both (`drinks.ts`
decides, by the section's name). It first started at 5 and 9 sections; Nidup wanted one look for all shops. A "Sections" button stays in the tab bar and opens the same picker as a sheet. The book
(D-27) stays. Items whose names differ only by a known size word are one card with a row per size: they are still
separate menu items, so prices, stock, orders and bills do not change. An item without a photo is a slim row
instead of a large coloured tile, and photo cards fill up beside each other first.

**D-43 - Staff close the shop by hand, and open it by hand.** Nidup wants a QR code to be useless once the shop
has closed (1 January 2027). Chose one switch for the whole shop over opening hours, because small shops close
when the last guest leaves, and over switching off each table. Guests see a closed page without the menu. A
phone that already ordered still sees its bill. Only guests are stopped: staff finish open orders, take payment,
phone orders and counter sales. The risk is forgetting to open again, so the board says "closed" on every tab, turns
red after 5 hours, and asks at every unlock. It is separate from the operator's pause (`shops.status`).

# Onboarding a restaurant

Easiest: sign in at `/admin/` and use **Add a restaurant** (see "The super admin page" below). The command does the same and can add many at once.

One command creates everything a restaurant needs: the shop, the owner's login, the staff PIN, tables T1..Tn with QR codes, and (optionally) the menu from a spreadsheet. Code: `src/onboard/`.

## 1. Get the menu (optional)

Send the owner `onboarding/menu-template.csv` to fill in with Excel or Google Sheets, one dish per row:

| column | what to write |
|---|---|
| section | Starters, Mains, Momo, Drinks... A blank cell repeats the section above. Sections appear in the order of their first dish. |
| dish | The name customers see. Each must be different. |
| price | Nu, e.g. `180` or `Nu 1,200`. Prices include GST. |
| veg | `yes` or `no` |
| dzongkha | Optional Dzongkha name. |

Save as CSV. If the sheet has a mistake, the command lists every bad row and imports nothing. Skip the sheet entirely and the owner types dishes under **Menu** in their dashboard.

Photos: dishes whose names match a bundled photo (Ema Datshi, momo, Suja...) get one automatically (`src/menu/photos.ts`). Others show a coloured tile.

## 2. Create the restaurant

One restaurant:

    npm run new-shop -- --name "Ama's Kitchen" --email owner@amaskitchen.bt --tables 12 --menu onboarding/ama.csv

Many restaurants: list them in a copy of `onboarding/restaurants-template.csv` (columns: name, email, tables, menu, gst, tin, plan, slug, prefix, pin; only name and email are required, menu paths are relative to the list), then:

    npm run new-shop -- --batch onboarding/restaurants.csv --check     # checks every row and menu, writes nothing
    npm run new-shop -- --batch onboarding/restaurants.csv

Every row and menu is checked before anything is written. Logins go to `onboard-results-<time>.csv` next to the list, never to the screen. It is git-ignored: send each owner their line privately, then delete it.

Options: `--slug` (link name, default from the name), `--gst --tin <TIN>`, `--prefix` (invoice prefix, default the initials), `--plan full|sink|menu_only`, `--pin` (default random 4 digits). `npm run new-shop` alone prints them all.

## 3. Hand over

Send the owner: dashboard link (`/owner/`), email, temporary password, staff PIN. They then:
1. **Settings** → change the temporary password.
2. **Tables & QR** → Print all QR codes, stick one on each table.
3. Open `/staff/` on the kitchen tablet, sign in once with the owner email and password, then staff use the PIN.
4. Check the menu under **Menu**, fix prices, mark sold-out dishes.

## Re-running

Run the same command again (same link name and email) to update prices or add dishes from a new sheet, or to add tables. It never resets the password or PIN, never changes existing QR codes, and leaves dishes that are not in the sheet as they are (remove those in the dashboard).

Refused on purpose: an email that already owns another restaurant (owner login is by email alone), and a link name that belongs to a different owner.

## The super admin page

`/admin/` lists every restaurant, resets a forgotten owner password or staff PIN, adds a restaurant, changes a plan, pauses a restaurant, and switches pickup orders and the table ring on or off. A change asks for a new code from your phone when the last one is older than 10 minutes. Switch on "This is my own laptop" when you sign in, and that browser needs the code only once every 10 days: sign-ins and changes there take just the password. **My login** changes your password and makes every laptop ask for a code again. Signing in on another browser signs the first one out. It has its own login, made from the command line by whoever holds the database address:

    npm run new-admin -- --email you@example.bt --live
    npm run new-admin -- --email you@example.bt --live --reset     # lost the password or the phone

`--live` asks for the live database address (Neon: Connect, pooled switched off, Copy). The address stays hidden and is not saved. Never put it in `.env`: the tests would then run on real restaurants. Without `--live` the command uses the local database.

It asks for a password of your own, 12 or more characters. Press Enter without typing and it makes one. Then it prints a QR code for an authenticator app and the same code as a typed key, once. Save both in a password manager: with the key, a new phone works without a reset.

**An owner forgot the password:** check it is really the owner (call the number you know), then `/admin/` -> Reset owner password, and send the new one privately. It also clears the pause after 10 wrong tries on that email. If the same internet connection had 20 wrong tries, wait up to 15 minutes.

**You lost the admin password or phone:** run the second command. The old password, the old phone's codes, trusted laptops and open admin sessions stop at once, and a pause after wrong codes ends. The way back in is your Neon account, so give that a strong password, two-step sign-in and its own recovery codes.

## On the VPS

The production image has no TypeScript runner; run the compiled command in the migrate container, with the onboarding folder mounted so it can read the sheets and write the results file:

    docker compose --env-file .env.production --profile ops run --rm \
      -v "$PWD/onboarding:/app/onboarding" -e PUBLIC_BASE_URL=https://<your domain> \
      migrate node dist/onboard/cli.js --batch onboarding/restaurants.csv

The container runs as the `node` user: the mounted folder must be writable by it for the results file.

## After handover

Owners change their own password and the staff PIN under **Settings** (`src/owner/account.ts`). Ask them to replace the temporary password on day one, and to change the PIN whenever a staff member leaves.

Owners add their own logo and cover photo in Settings, and a photo and a short description for any dish in Menu. Their photo replaces the stock one.

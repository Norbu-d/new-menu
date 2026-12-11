/**
 * Operator command: onboard one restaurant, or many from a list.
 *
 *   local:  npm run new-shop -- --name "Ama's Kitchen" --email owner@ama.bt --tables 12 --menu menus/ama.csv
 *           npm run new-shop -- --batch menus/restaurants.csv
 *   VPS:    see docs/onboarding.md (runs dist/onboard/cli.js in the migrate container)
 *
 * Single mode prints the owner password and staff PIN once. Batch mode writes them to a results file
 * next to the list, never to the screen, so they do not end up in terminal scrollback or logs.
 */
import { PrismaClient, type ShopTier } from "@prisma/client";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve, basename } from "node:path";
import { parseMenuCsv, parseShopsCsv, type MenuRow } from "./csv.js";
import { onboardShop, OnboardError, type NewShopInput, type NewShopResult } from "./newShop.js";

const USAGE = `Onboard a restaurant.

  npm run new-shop -- --name "<restaurant name>" --email <owner email> [options]
  npm run new-shop -- --batch <restaurants.csv>

Options:
  --menu <file.csv>    Menu sheet (columns: section, dish, price, veg[, dzongkha]). Optional:
                       the owner can type the menu in the dashboard instead.
  --tables <n>         Tables T1..Tn to create (default 10).
  --slug <link-name>   Name used in the menu link (default: made from the restaurant name).
  --gst --tin <TIN>    The restaurant is GST registered (prices include GST).
  --prefix <ABC>       Invoice number prefix (default: initials of the name).
  --plan <full|sink|menu_only>   What they pay for (default full).
  --pin <digits>       Staff PIN (default: a random 4-digit PIN).
  --check              Read and check the files, write nothing.

Run it again for the same restaurant to update its menu or add tables. Logins are never reset.`;

type Args = Record<string, string | boolean>;
function parseArgs(argv: string[]): Args {
  const a: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i] ?? "";
    if (!k.startsWith("--")) throw new OnboardError(`Unexpected "${k}". Put a -- before each option name.`);
    const key = k.slice(2);
    if (["gst", "check", "help"].includes(key)) a[key] = true;
    else { const v = argv[++i]; if (v === undefined || v.startsWith("--")) throw new OnboardError(`--${key} needs a value.`); a[key] = v; }
  }
  return a;
}

function readMenu(file: string): MenuRow[] {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch { throw new OnboardError(`Cannot read the menu file ${file}.`); }
  const sheet = parseMenuCsv(text);
  if (sheet.errors.length) throw new OnboardError(`${basename(file)} has problems, nothing was imported:\n  - ${sheet.errors.join("\n  - ")}`);
  return sheet.items;
}

const yes = (s: string) => /^(y|yes|true|1)$/i.test(s.trim());
const base = () => (process.env.PUBLIC_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}`).replace(/\/$/, "");

function describe(r: NewShopResult, menuGiven: boolean): string {
  const m = r.menuItems;
  const lines = [
    `${r.status === "created" ? "Created" : "Updated"} "${r.name}"`,
    `  Owner dashboard:  ${base()}/owner/   sign in with ${r.ownerEmail}`,
  ];
  if (r.ownerPassword) lines.push(`  Owner password:   ${r.ownerPassword}`, `  Staff PIN:        ${r.staffPin}   (kitchen tablet: ${base()}/staff/)`);
  lines.push(
    `  Menu:             ${menuGiven ? `${m.added} added, ${m.updated} updated${m.notInSheet ? `, ${m.notInSheet} already in the dashboard and not in the sheet (left as they were)` : ""}` : "none imported: the owner adds dishes under Menu"}`,
    `  Tables:           ${r.tables.total} (${r.tables.added} new). Print the QR codes from Tables & QR.`,
  );
  return lines.join("\n");
}

async function single(db: PrismaClient, a: Args): Promise<void> {
  if (!a.name || !a.email) throw new OnboardError("--name and --email are required.\n\n" + USAGE);
  const menu = typeof a.menu === "string" ? readMenu(a.menu) : undefined;
  const input: NewShopInput = {
    name: String(a.name), ownerEmail: String(a.email), slug: a.slug ? String(a.slug) : undefined,
    tables: a.tables !== undefined ? Number(a.tables) : undefined, menu,
    gstRegistered: !!a.gst, tin: a.tin ? String(a.tin) : undefined, invoicePrefix: a.prefix ? String(a.prefix) : undefined,
    tier: a.plan ? (String(a.plan) as ShopTier) : undefined, pin: a.pin ? String(a.pin) : undefined,
  };
  if (a.check) { console.log(`OK: "${input.name}"${menu ? `, ${menu.length} dishes in ${a.menu}` : ""}. Nothing written (--check).`); return; }
  const r = await onboardShop(db, input);
  console.log(describe(r, !!menu));
  if (r.ownerPassword) console.log("\nSend the password and PIN to the owner privately. They are not shown again.");
}

const csvCell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

async function batch(db: PrismaClient, file: string, check: boolean): Promise<void> {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch { throw new OnboardError(`Cannot read ${file}.`); }
  const { shops, errors } = parseShopsCsv(text);
  if (errors.length) throw new OnboardError(errors.join("\n"));
  const dir = dirname(resolve(file));

  // Check every row and menu first, so a typo in row 18 does not leave 17 shops half-done.
  const inputs: { line: number; input?: NewShopInput; error?: string }[] = shops.map((s) => {
    try {
      if (!s.name || !s.email) throw new OnboardError("name and email are required.");
      return {
        line: s.line,
        input: {
          name: s.name, ownerEmail: s.email, slug: s.slug || undefined, tables: s.tables ? Number(s.tables) : undefined,
          menu: s.menu ? readMenu(resolve(dir, s.menu)) : undefined, gstRegistered: yes(s.gst), tin: s.tin || undefined,
          invoicePrefix: s.prefix || undefined, tier: (s.tier || undefined) as ShopTier | undefined, pin: s.pin || undefined,
        },
      };
    } catch (e) { return { line: s.line, error: e instanceof Error ? e.message : String(e) }; }
  });
  const bad = inputs.filter((i) => i.error);
  if (bad.length) throw new OnboardError(`Fix these rows in ${basename(file)} first, nothing was written:\n${bad.map((b) => `  Row ${b.line}: ${b.error}`).join("\n")}`);
  if (check) { console.log(`OK: ${inputs.length} restaurants checked. Nothing written (--check).`); return; }

  const out: string[] = ["restaurant,status,link_name,owner_email,owner_password,staff_pin,dishes_added,dishes_updated,tables,owner_dashboard,error"];
  let ok = 0;
  for (const { line, input } of inputs) {
    try {
      const r = await onboardShop(db, input!);
      ok++;
      out.push([r.name, r.status, r.slug, r.ownerEmail, r.ownerPassword ?? "(unchanged)", r.staffPin ?? "(unchanged)", r.menuItems.added, r.menuItems.updated, r.tables.total, `${base()}/owner/`, ""].map(csvCell).join(","));
      console.log(`  Row ${line}: ${r.status} "${r.name}" (${r.slug}), ${r.menuItems.added + r.menuItems.updated} dishes, ${r.tables.total} tables`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      out.push([input!.name, "failed", "", input!.ownerEmail, "", "", "", "", "", "", msg].map(csvCell).join(","));
      console.log(`  Row ${line}: FAILED "${input!.name}": ${msg}`);
    }
  }
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  const resultFile = resolve(dir, `onboard-results-${stamp}.csv`);
  writeFileSync(resultFile, out.join("\n") + "\n", { mode: 0o600 });
  console.log(`\n${ok} of ${inputs.length} done. Logins for new restaurants are in:\n  ${resultFile}\nSend each owner their line privately, then delete the file.`);
}

async function main(): Promise<void> {
  const a = parseArgs(process.argv.slice(2));
  if (a.help || process.argv.length <= 2) { console.log(USAGE); return; }
  const url = process.env.DIRECT_DATABASE_URL;
  if (!url) throw new OnboardError("DIRECT_DATABASE_URL is not set (the owner database role, as for the seed).");
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    if (typeof a.batch === "string") await batch(db, a.batch, !!a.check);
    else await single(db, a);
  } finally { await db.$disconnect(); }
}

main().catch((e) => {
  console.error(e instanceof OnboardError ? `\n${e.message}\n` : e);
  process.exitCode = 1;
});

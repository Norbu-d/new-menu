/**
 * Platform-operator onboarding: create a restaurant with its owner login, staff PIN, tables and menu.
 * Runs as the owner DB role (DIRECT_DATABASE_URL), like the seed and ops/set-tier.mjs: there is no
 * tenant yet, so RLS cannot apply. Never exposed over HTTP.
 *
 * Re-runnable: for a shop that already exists it only upserts the menu and adds missing tables.
 * It never resets a password or PIN and never rotates a table token (printed QR codes keep working).
 */
import { Prisma, type PrismaClient, type ShopTier } from "@prisma/client";
import { randomBytes, randomInt } from "node:crypto";
import { hashSecret } from "../auth/hash.js";
import type { MenuRow } from "./csv.js";

export type NewShopInput = {
  name: string;
  slug?: string;
  ownerEmail: string;
  ownerName?: string;
  tables?: number;
  menu?: MenuRow[];
  gstRegistered?: boolean;
  tin?: string;
  invoicePrefix?: string;
  tier?: ShopTier;
  pin?: string;
};

export type NewShopResult = {
  status: "created" | "updated";
  shopId: string;
  name: string;
  slug: string;
  ownerEmail: string;
  /** Only on create. Shown once to the operator; only its hash is stored. */
  ownerPassword?: string;
  staffPin?: string;
  menuItems: { added: number; updated: number; notInSheet: number };
  tables: { added: number; total: number };
};

export class OnboardError extends Error {}

const TIERS: ShopTier[] = ["full", "sink", "menu_only"];
const newToken = () => randomBytes(12).toString("base64url"); // same shape as src/owner/tables.ts

/** "Ama's Kitchen, Thimphu" -> "amas-kitchen-thimphu" */
export function slugify(name: string): string {
  return name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
}

/** Initials of up to three words: "Ama's Kitchen Thimphu" -> "AKT". */
export function defaultPrefix(name: string): string {
  const words = name.replace(/['’]/g, "").split(/[^A-Za-z0-9]+/).filter(Boolean);
  const p = words.slice(0, 3).map((w) => w[0]).join("").toUpperCase();
  return p.length >= 2 ? p : (words[0] ?? "INV").slice(0, 3).toUpperCase();
}

/** 12 characters from an alphabet with no look-alikes (no 0/o, 1/l/i), grouped for reading aloud. */
export function newPassword(): string {
  const a = "abcdefghjkmnpqrstuvwxyz23456789";
  const s = Array.from({ length: 12 }, () => a[randomInt(a.length)]).join("");
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

/** 4 digits, never all the same or a straight run (1234, 4321). */
export function newPin(): string {
  for (;;) {
    const p = String(randomInt(10000)).padStart(4, "0");
    if (weakPin(p)) continue;
    return p;
  }
}
export function weakPin(p: string): boolean {
  if (/^(\d)\1+$/.test(p)) return true;
  const d = [...p].map(Number);
  const up = d.every((v, i) => i === 0 || v === (d[i - 1] ?? NaN) + 1);
  const down = d.every((v, i) => i === 0 || v === (d[i - 1] ?? NaN) - 1);
  return up || down;
}

/** Shared by the command line and the super admin page: the same rules, whoever adds the restaurant. */
export function validateShop(input: NewShopInput): Required<Pick<NewShopInput, "name" | "slug" | "ownerEmail" | "tables" | "tier" | "invoicePrefix">> {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 80) throw new OnboardError("Restaurant name must be 2-80 characters.");
  const slug = (input.slug?.trim() || slugify(name)).toLowerCase();
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length < 3 || slug.length > 40)
    throw new OnboardError(`Link name "${slug}" must be 3-40 lowercase letters, numbers and single hyphens.`);
  const ownerEmail = input.ownerEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail) || ownerEmail.length > 254) throw new OnboardError(`"${input.ownerEmail}" is not an email address.`);
  const tables = input.tables ?? 10;
  if (!Number.isInteger(tables) || tables < 0 || tables > 200) throw new OnboardError("Tables must be a whole number from 0 to 200.");
  const tier = input.tier ?? "full";
  if (!TIERS.includes(tier)) throw new OnboardError(`Plan must be one of ${TIERS.join(", ")}.`);
  const invoicePrefix = (input.invoicePrefix?.trim() || defaultPrefix(name)).toUpperCase();
  if (!/^[A-Z0-9]{1,6}$/.test(invoicePrefix)) throw new OnboardError(`Invoice prefix "${invoicePrefix}" must be 1-6 letters or numbers.`);
  if (input.gstRegistered && !input.tin?.trim()) throw new OnboardError("A GST-registered restaurant needs its TIN.");
  if (input.pin !== undefined && (!/^\d{4,8}$/.test(input.pin) || weakPin(input.pin))) throw new OnboardError("Staff PIN must be 4-8 digits and not an easy one like 1111 or 1234.");
  return { name, slug, ownerEmail, tables, tier, invoicePrefix };
}

export async function onboardShop(db: PrismaClient, input: NewShopInput): Promise<NewShopResult> {
  const v = validateShop(input);
  const existing = await db.shop.findUnique({ where: { slug: v.slug } });

  // Owner login is by email alone; the same email on two shops makes login ambiguous (src/auth/owner.ts).
  const clash = await db.user.findFirst({ where: { email: v.ownerEmail, role: "owner", shop: { slug: { not: v.slug } } }, include: { shop: true } });
  if (clash) throw new OnboardError(`${v.ownerEmail} already owns "${clash.shop.name}" (${clash.shop.slug}). Use a different email.`);

  if (existing) {
    const owner = await db.user.findFirst({ where: { shop_id: existing.id, role: "owner" } });
    if (owner && owner.email !== v.ownerEmail)
      throw new OnboardError(`"${v.slug}" already exists with owner ${owner.email}, not ${v.ownerEmail}. Check the link name.`);
  }

  // Hash outside the transaction: argon2 is slow on purpose.
  const ownerPassword = existing ? undefined : newPassword();
  const staffPin = existing ? undefined : input.pin ?? newPin();
  const ownerHash = ownerPassword ? await hashSecret(ownerPassword) : undefined;
  const pinHash = staffPin ? await hashSecret(staffPin) : undefined;

  return db.$transaction(async (tx) => {
    let shopId: string;
    if (!existing) {
      const shop = await tx.shop.create({
        data: {
          name: v.name, slug: v.slug, tier: v.tier, status: "trial",
          gst_registered: !!input.gstRegistered, tin: input.tin?.trim() || null,
          prices_include_gst: true, invoice_prefix: v.invoicePrefix, business_day_cutoff: 240,
        },
      });
      shopId = shop.id;
    } else shopId = existing.id;

    const filled = await fillShop(tx, shopId, input, v, existing ? undefined : { ownerHash: ownerHash!, pinHash: pinHash! });
    return {
      status: existing ? "updated" : "created", shopId, name: existing?.name ?? v.name, slug: v.slug, ownerEmail: v.ownerEmail,
      ownerPassword, staffPin, ...filled,
    } satisfies NewShopResult;
  }, { timeout: 60_000 });
}

/**
 * Everything inside the shop: logins (only for a new shop), menu and tables. Touches one shop's rows
 * only, so it runs as the owner role (command line) or as the app role inside that tenant (admin page).
 */
export async function fillShop(
  tx: Prisma.TransactionClient, shopId: string, input: NewShopInput, v: ReturnType<typeof validateShop>, logins?: { ownerHash: string; pinHash: string },
): Promise<Pick<NewShopResult, "menuItems" | "tables">> {
  if (logins) {
    await tx.invoiceCounter.create({ data: { shop_id: shopId, next_serial: 1 } });
    await tx.user.create({ data: { shop_id: shopId, role: "owner", email: v.ownerEmail, password_hash: logins.ownerHash, name: input.ownerName?.trim() || "Owner" } });
    await tx.user.create({ data: { shop_id: shopId, role: "worker", pin_hash: logins.pinHash, name: "Counter Staff" } });
    await tx.subscription.create({
      data: { shop_id: shopId, plan: v.tier, status: "trialing", period_end: new Date(Date.now() + 30 * 24 * 3600 * 1000), amount: new Prisma.Decimal("0.00") },
    });
  }

  // Menu: upsert by name, in sheet order. Dishes missing from the sheet are left alone.
  const menu = { added: 0, updated: 0, notInSheet: 0 };
  if (input.menu?.length) {
    const before = await tx.menuItem.findMany({ where: { shop_id: shopId, deleted_at: null }, select: { name: true } });
    const had = new Set(before.map((b) => b.name));
    for (const [i, it] of input.menu.entries()) {
      const data = { name_dzongkha: it.name_dzongkha, price: new Prisma.Decimal(it.price), category: it.category, sort_order: i * 10, is_veg: it.is_veg, available: true, deleted_at: null };
      await tx.menuItem.upsert({ where: { shop_id_name: { shop_id: shopId, name: it.name } }, update: data, create: { shop_id: shopId, name: it.name, ...data } });
      if (had.has(it.name)) menu.updated++; else menu.added++;
    }
    const inSheet = new Set(input.menu.map((m) => m.name));
    menu.notInSheet = before.filter((b) => !inSheet.has(b.name)).length;
  }

  // Tables T1..Tn: add the missing ones only, never touch existing tokens.
  const have = new Set((await tx.table.findMany({ where: { shop_id: shopId }, select: { label: true } })).map((t) => t.label));
  let added = 0;
  for (let n = 1; n <= v.tables; n++) {
    if (have.has(`T${n}`)) continue;
    await tx.table.create({ data: { shop_id: shopId, label: `T${n}`, token: newToken() } });
    added++;
  }
  const total = await tx.table.count({ where: { shop_id: shopId, is_counter: false } });

  return { menuItems: menu, tables: { added, total } };
}

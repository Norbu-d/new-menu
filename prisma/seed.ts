/**
 * Demo shop for local development and the demo video.
 * Re-runnable: upserts by natural keys, never duplicates rows, never touches orders.
 *
 * Credentials come from SEED_OWNER_PASSWORD / SEED_STAFF_PIN (see .env.example).
 */
import { PrismaClient, Prisma } from "@prisma/client";
import { hashSecret } from "../src/auth/hash.js";
import { randomBytes } from "node:crypto";

// Seeds as the table-owner role (DIRECT_DATABASE_URL): the app role is bound by RLS.
const prisma = new PrismaClient({ datasourceUrl: process.env.DIRECT_DATABASE_URL ?? process.env.DATABASE_URL });

const SHOP_SLUG = "demo-kitchen";
const OWNER_EMAIL = "owner@demo-kitchen.test";
const OWNER_PASSWORD = process.env.SEED_OWNER_PASSWORD ?? "demo-owner-password";
const STAFF_PIN = process.env.SEED_STAFF_PIN ?? "4826";
const TABLE_COUNT = 8;

type SeedItem = {
  name: string;
  name_dzongkha?: string;
  price: string; // Nu, as string so it never passes through a float
  category: string;
  is_veg: boolean;
};

// name_dzongkha left empty on purpose: to be filled by a native speaker, not guessed.
// Typical Thimphu café / restaurant prices, Nu, 2026.
// Listed in menu order: sections appear in the order of their first dish.
const MENU: SeedItem[] = [
  { name: "Sha Phaley (2 pcs)", price: "150.00", category: "Starters", is_veg: false },
  { name: "Chilli Chicken", price: "260.00", category: "Starters", is_veg: false },
  { name: "Pork Ribs Dry Fry", price: "320.00", category: "Starters", is_veg: false },
  { name: "Veg Pakora", price: "120.00", category: "Starters", is_veg: true },
  { name: "Veg Spring Rolls", price: "140.00", category: "Starters", is_veg: true },
  { name: "Ema Datshi", price: "180.00", category: "Mains", is_veg: true },
  { name: "Kewa Datshi", price: "160.00", category: "Mains", is_veg: true },
  { name: "Shamu Datshi", price: "200.00", category: "Mains", is_veg: true },
  { name: "Phaksha Paa", price: "280.00", category: "Mains", is_veg: false },
  { name: "Jasha Maru", price: "250.00", category: "Mains", is_veg: false },
  { name: "Nosha Paa (Beef with Radish)", price: "280.00", category: "Mains", is_veg: false },
  { name: "Sikam Paa (Dried Pork Belly)", price: "320.00", category: "Mains", is_veg: false },
  { name: "Veg Momo (8 pcs)", price: "120.00", category: "Momo", is_veg: true },
  { name: "Cheese Momo (8 pcs)", price: "140.00", category: "Momo", is_veg: true },
  { name: "Beef Momo (8 pcs)", price: "160.00", category: "Momo", is_veg: false },
  { name: "Pork Momo (8 pcs)", price: "160.00", category: "Momo", is_veg: false },
  { name: "Chicken Momo (8 pcs)", price: "150.00", category: "Momo", is_veg: false },
  { name: "Fried Chicken Momo (8 pcs)", price: "170.00", category: "Momo", is_veg: false },
  { name: "Hoentoe (Buckwheat Dumplings)", price: "160.00", category: "Momo", is_veg: true },
  { name: "Chicken Thukpa", price: "180.00", category: "Noodles & Rice", is_veg: false },
  { name: "Bathup (Hand-cut Noodle Soup)", price: "170.00", category: "Noodles & Rice", is_veg: false },
  { name: "Puta (Buckwheat Noodles)", price: "160.00", category: "Noodles & Rice", is_veg: true },
  { name: "Veg Chowmein", price: "150.00", category: "Noodles & Rice", is_veg: true },
  { name: "Chicken Fried Rice", price: "200.00", category: "Noodles & Rice", is_veg: false },
  { name: "Egg Fried Rice", price: "170.00", category: "Noodles & Rice", is_veg: false },
  { name: "Red Rice", price: "60.00", category: "Sides", is_veg: true },
  { name: "Steamed White Rice", price: "50.00", category: "Sides", is_veg: true },
  { name: "Ezay (Chilli Salsa)", price: "60.00", category: "Sides", is_veg: true },
  { name: "Goen Hogay (Cucumber Salad)", price: "90.00", category: "Sides", is_veg: true },
  { name: "Khur-le (Buckwheat Pancake)", price: "80.00", category: "Sides", is_veg: true },
  { name: "Gulab Jamun (2 pcs)", price: "80.00", category: "Desserts", is_veg: true },
  { name: "Rice Kheer", price: "90.00", category: "Desserts", is_veg: true },
  { name: "Ice Cream (2 scoops)", price: "120.00", category: "Desserts", is_veg: true },
  { name: "Suja (Butter Tea)", price: "50.00", category: "Drinks", is_veg: true },
  { name: "Milk Tea", price: "40.00", category: "Drinks", is_veg: true },
  { name: "Black Tea", price: "30.00", category: "Drinks", is_veg: true },
  { name: "Lemon Ginger Honey Tea", price: "70.00", category: "Drinks", is_veg: true },
  { name: "Fresh Lime Soda", price: "80.00", category: "Drinks", is_veg: true },
  { name: "Mango Lassi", price: "120.00", category: "Drinks", is_veg: true },
  { name: "Cappuccino", price: "130.00", category: "Drinks", is_veg: true },
  { name: "Coke (300 ml)", price: "60.00", category: "Drinks", is_veg: true },
];

const newToken = () => randomBytes(12).toString("base64url");

async function main(): Promise<void> {
  const shop = await prisma.shop.upsert({
    where: { slug: SHOP_SLUG },
    update: {},
    create: {
      name: "Demo Kitchen Thimphu",
      slug: SHOP_SLUG,
      tin: "DEMO000001", // placeholder, not a real TIN
      gst_registered: true,
      prices_include_gst: true,
      gst_rate: new Prisma.Decimal("5.00"),
      invoice_prefix: "DK",
      business_day_cutoff: 240,
      status: "active",
    },
  });
  const shop_id = shop.id;

  await prisma.invoiceCounter.upsert({
    where: { shop_id },
    update: {},
    create: { shop_id, next_serial: 1 },
  });

  // Owner: real argon2id password (D-07).
  const ownerHash = await hashSecret(OWNER_PASSWORD);
  await prisma.user.upsert({
    where: { shop_id_email: { shop_id, email: OWNER_EMAIL } },
    update: { password_hash: ownerHash },
    create: { shop_id, role: "owner", email: OWNER_EMAIL, password_hash: ownerHash, name: "Demo Owner" },
  });

  // One shared staff PIN per shop (v1 scope).
  const pinHash = await hashSecret(STAFF_PIN);
  const worker = await prisma.user.findFirst({ where: { shop_id, role: "worker" } });
  if (worker) {
    await prisma.user.update({ where: { id: worker.id }, data: { pin_hash: pinHash, active: true } });
  } else {
    await prisma.user.create({ data: { shop_id, role: "worker", pin_hash: pinHash, name: "Counter Staff" } });
  }

  for (const [i, item] of MENU.entries()) {
    const data = {
      name_dzongkha: item.name_dzongkha ?? null,
      price: new Prisma.Decimal(item.price),
      category: item.category,
      sort_order: i * 10,
      is_veg: item.is_veg,
      available: true,
      deleted_at: null,
    };
    await prisma.menuItem.upsert({
      where: { shop_id_name: { shop_id, name: item.name } },
      update: data,
      create: { shop_id, name: item.name, ...data },
    });
  }

  for (let n = 1; n <= TABLE_COUNT; n++) {
    const label = `T${n}`;
    await prisma.table.upsert({
      where: { shop_id_label: { shop_id, label } },
      update: {}, // keep existing tokens: printed QR codes must keep working
      create: { shop_id, label, token: newToken() },
    });
  }

  await prisma.subscription.upsert({
    where: { shop_id_id: { shop_id, id: "00000000-0000-4000-8000-000000000001" } },
    update: {},
    create: {
      id: "00000000-0000-4000-8000-000000000001",
      shop_id,
      plan: "full",
      status: "trialing",
      period_end: new Date(Date.now() + 30 * 24 * 3600 * 1000),
      amount: new Prisma.Decimal("0.00"),
    },
  });

  const tables = await prisma.table.findMany({ where: { shop_id }, orderBy: { label: "asc" } });
  const items = await prisma.menuItem.count({ where: { shop_id } });

  console.log(`Seeded shop "${shop.name}" (${shop.slug})`);
  console.log(`  menu items: ${items}, tables: ${tables.length}`);
  console.log(`  owner login: ${OWNER_EMAIL} (password from SEED_OWNER_PASSWORD or the seed default)`);
  console.log(`  staff PIN: from SEED_STAFF_PIN or the seed default`);
  console.log(`  table QR links (short link -> menu):`);
  for (const t of tables) console.log(`    ${t.label}: /q/${t.token}  ->  /m/${shop.slug}/t/${t.token}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

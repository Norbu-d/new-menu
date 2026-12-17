// Operator-only: set what a shop pays for. Owners cannot change their own tier (it is not in the
// owner settings API). Runs as the owner DB role.
//
//   local:  node --env-file=.env ops/set-tier.mjs demo-kitchen sink
//   VPS:    docker compose --env-file .env.production --profile ops run --rm migrate node ops/set-tier.mjs <slug> <tier>
import { PrismaClient } from "@prisma/client";

const TIERS = ["menu_only", "sink", "full"];
const [slug, tier] = process.argv.slice(2);
if (!slug || !TIERS.includes(tier)) {
  console.error(`usage: set-tier.mjs <shop-slug> <${TIERS.join("|")}>`);
  process.exit(2);
}
const prisma = new PrismaClient({ datasourceUrl: process.env.DIRECT_DATABASE_URL });
try {
  const before = await prisma.shop.findUnique({ where: { slug }, select: { tier: true, name: true } });
  if (!before) {
    console.error(`no shop with slug ${slug}`);
    process.exit(1);
  }
  await prisma.shop.update({ where: { slug }, data: { tier } });
  console.log(`${before.name}: ${before.tier} -> ${tier}`);
  if (before.tier === "full" && tier !== "full") {
    console.log("Note: stored orders and invoices are kept; they reappear if the shop returns to full.");
  }
} finally {
  await prisma.$disconnect();
}

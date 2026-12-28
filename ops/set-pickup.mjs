// Operator-only: turn pickup orders (D-33) on or off for one shop. Owners then choose how they take
// payment and whether tables are called too. Runs as the owner DB role.
//
//   local:  node --env-file=.env ops/set-pickup.mjs demo-kitchen on
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

const [slug, state] = process.argv.slice(2);
if (!slug || !["on", "off"].includes(state)) {
  console.error("usage: set-pickup.mjs <shop-slug> <on|off>");
  process.exit(2);
}
const prisma = new PrismaClient({ datasourceUrl: process.env.DIRECT_DATABASE_URL });
const token = () => randomBytes(12).toString("base64url");
try {
  const shop = await prisma.shop.findUnique({ where: { slug }, select: { id: true, name: true, tier: true } });
  if (!shop) {
    console.error(`no shop with slug ${slug}`);
    process.exitCode = 1;
  } else {
    const enabled = state === "on";
    const open = await prisma.pickupOrder.count({ where: { shop_id: shop.id, order: { status: { in: ["pending", "preparing"] } } } });
    if (!enabled && open) {
      console.error(`${shop.name} still has ${open} pickup order(s) on the board. Finish or cancel them first.`);
      process.exit(1);
    }
    await prisma.pickupSettings.upsert({ where: { shop_id: shop.id }, update: { enabled }, create: { shop_id: shop.id, enabled, token: token(), screen_token: token() } });
    console.log(`${shop.name}: pickup ${state}${enabled && shop.tier !== "full" ? " (works only on the full plan)" : ""}`);
  }
} finally {
  await prisma.$disconnect();
}

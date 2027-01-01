import { PrismaClient, Prisma } from "@prisma/client";
import { randomBytes } from "node:crypto";
import { hashSecret } from "../src/auth/hash.js";

/** Owner-role client (bypasses RLS) for fixtures and cleanup only. Never use it in app code. */
export const ownerDb = new PrismaClient({ datasourceUrl: process.env.DIRECT_DATABASE_URL });

export type Fixture = {
  shopId: string;
  slug: string;
  ownerEmail: string;
  ownerPassword: string;
  pin: string;
  itemId: string;
};

export async function createShop(pin = "1357"): Promise<Fixture> {
  const tag = randomBytes(4).toString("hex");
  const ownerPassword = `pw-${tag}-correct-horse`;
  const shop = await ownerDb.shop.create({
    data: { name: `Test Shop ${tag}`, slug: `test-${tag}`, status: "active" },
  });
  const ownerEmail = `owner-${tag}@test.local`;
  await ownerDb.user.create({
    data: { shop_id: shop.id, role: "owner", email: ownerEmail, password_hash: await hashSecret(ownerPassword), name: "Owner" },
  });
  await ownerDb.user.create({
    data: { shop_id: shop.id, role: "worker", pin_hash: await hashSecret(pin), name: "Staff" },
  });
  const item = await ownerDb.menuItem.create({
    data: { shop_id: shop.id, name: `Ema Datshi ${tag}`, price: new Prisma.Decimal("180.00"), category: "Mains" },
  });
  return { shopId: shop.id, slug: shop.slug, ownerEmail, ownerPassword, pin, itemId: item.id };
}

export async function addTable(shopId: string, label = "T1"): Promise<{ id: string; token: string; label: string }> {
  const token = randomBytes(16).toString("base64url");
  const t = await ownerDb.table.create({ data: { shop_id: shopId, label, token } });
  return { id: t.id, token, label };
}

export async function addItem(
  shopId: string,
  name: string,
  price: string,
  extra: Partial<{ available: boolean; is_exempt: boolean; category: string; deleted_at: Date }> = {},
): Promise<string> {
  const it = await ownerDb.menuItem.create({
    data: { shop_id: shopId, name, price: new Prisma.Decimal(price), category: extra.category ?? "Mains", ...extra },
  });
  return it.id;
}

/** Delete a fixture shop and everything under it, children first. */
export async function dropShop(shopId: string): Promise<void> {
  const w = { where: { shop_id: shopId } };
  await ownerDb.orderEvent.deleteMany(w);
  await ownerDb.orderItemRemoval.deleteMany(w);
  await ownerDb.orderItem.deleteMany(w);
  await ownerDb.phoneOrder.deleteMany(w);
  await ownerDb.orderCall.deleteMany(w);
  await ownerDb.pickupOrder.deleteMany(w);
  await ownerDb.pickupSettings.deleteMany(w);
  await ownerDb.order.deleteMany(w);
  await ownerDb.dayReconciliation.deleteMany(w);
  await ownerDb.creditNote.deleteMany(w);
  await ownerDb.billPayment.deleteMany(w);
  await ownerDb.tableSession.deleteMany(w);
  await ownerDb.table.deleteMany(w);
  await ownerDb.stockChange.deleteMany(w);
  await ownerDb.menuItem.deleteMany(w);
  await ownerDb.image.deleteMany(w);
  await ownerDb.authSession.deleteMany(w);
  await ownerDb.device.deleteMany(w);
  await ownerDb.user.deleteMany(w);
  await ownerDb.invoiceCounter.deleteMany(w);
  await ownerDb.payment.deleteMany(w);
  await ownerDb.subscription.deleteMany(w);
  // The admin page's log outlives a restaurant on purpose; a fixture may take its entries with it.
  if (await ownerDb.operatorAction.count({ where: { target_shop_id: shopId } })) {
    await ownerDb.$transaction([
      ownerDb.$executeRaw`ALTER TABLE operator_actions DISABLE TRIGGER operator_actions_no_change`,
      ownerDb.operatorAction.deleteMany({ where: { target_shop_id: shopId } }),
      ownerDb.$executeRaw`ALTER TABLE operator_actions ENABLE TRIGGER operator_actions_no_change`,
    ]);
  }
  await ownerDb.shop.delete({ where: { id: shopId } });
}

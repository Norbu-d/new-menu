import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { prisma } from "../src/db/client.js";
import { withTenant } from "../src/db/tenant.js";
import { createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let A: Fixture;
let B: Fixture;

before(async () => {
  A = await createShop();
  B = await createShop();
});
after(async () => {
  await dropShop(A.shopId);
  await dropShop(B.shopId);
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("tenant isolation (RLS)", () => {
  it("app connects as a role that is not superuser, not BYPASSRLS, not the table owner", async () => {
    const [r] = await prisma.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean; owns: boolean }[]>`
      SELECT r.rolsuper, r.rolbypassrls,
             EXISTS (SELECT 1 FROM pg_tables t WHERE t.schemaname = 'public' AND t.tableowner = current_user) AS owns
      FROM pg_roles r WHERE r.rolname = current_user`;
    assert.deepEqual(r, { rolsuper: false, rolbypassrls: false, owns: false });
  });

  it("every table with a shop_id column has RLS enabled AND forced", async () => {
    const rows = await ownerDb.$queryRaw<{ relname: string; rls: boolean; forced: boolean }[]>`
      SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
        AND EXISTS (SELECT 1 FROM information_schema.columns col
                    WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'shop_id')`;
    assert.ok(rows.length >= 12, `expected >= 12 shop tables, got ${rows.length}`);
    const unprotected = rows.filter((r) => !r.rls || !r.forced).map((r) => r.relname);
    assert.deepEqual(unprotected, [], `tables without forced RLS: ${unprotected.join(", ")}`);
  });

  it("outside withTenant the app sees no shop rows at all", async () => {
    assert.equal(await prisma.menuItem.count(), 0);
    assert.equal(await prisma.user.count(), 0);
  });

  it("inside withTenant(A) the app sees A's rows and none of B's", async () => {
    const res = await withTenant(A.shopId, async (tx) => ({
      own: await tx.menuItem.findUnique({ where: { id: A.itemId } }),
      other: await tx.menuItem.findUnique({ where: { id: B.itemId } }),
      otherByShop: await tx.menuItem.count({ where: { shop_id: B.shopId } }),
      users: await tx.user.findMany({ select: { shop_id: true } }),
    }));
    assert.ok(res.own, "own item visible");
    assert.equal(res.other, null, "deliberate cross-tenant read returns nothing");
    assert.equal(res.otherByShop, 0);
    assert.ok(res.users.length > 0 && res.users.every((u) => u.shop_id === A.shopId));
  });

  it("withTenant(A) cannot write a row into shop B", async () => {
    await assert.rejects(
      withTenant(A.shopId, (tx) =>
        tx.menuItem.create({
          data: { shop_id: B.shopId, name: "smuggled", price: new Prisma.Decimal("1.00"), category: "x" },
        }),
      ),
      /row-level security|violates/i,
    );
  });

  it("withTenant(A) cannot update or delete shop B's rows", async () => {
    const n = await withTenant(A.shopId, async (tx) => ({
      upd: (await tx.menuItem.updateMany({ where: { id: B.itemId }, data: { price: new Prisma.Decimal("0.01") } })).count,
      del: (await tx.menuItem.deleteMany({ where: { id: B.itemId } })).count,
    }));
    assert.deepEqual(n, { upd: 0, del: 0 });
    const still = await ownerDb.menuItem.findUnique({ where: { id: B.itemId } });
    assert.equal(still?.price.toString(), "180");
  });

  it("the tenant setting does not leak to the next query on a pooled connection", async () => {
    for (let i = 0; i < 20; i++) {
      await withTenant(i % 2 ? A.shopId : B.shopId, (tx) => tx.menuItem.count());
      const [s] = await prisma.$queryRaw<{ v: string | null }[]>`SELECT current_setting('app.shop_id', true) AS v`;
      assert.ok(!s?.v, `leaked app.shop_id=${s?.v}`);
      assert.equal(await prisma.menuItem.count(), 0);
    }
  });

  it("order_events is append-only for the app role", async () => {
    await assert.rejects(
      withTenant(A.shopId, (tx) => tx.$executeRaw`UPDATE order_events SET reason = 'x'`),
      /permission denied/i,
    );
    await assert.rejects(
      withTenant(A.shopId, (tx) => tx.$executeRaw`DELETE FROM order_events`),
      /permission denied/i,
    );
  });

  it("the app role cannot create shops", async () => {
    await assert.rejects(prisma.shop.create({ data: { name: "rogue", slug: "rogue-shop" } }), /denied|row-level/i);
  });
});

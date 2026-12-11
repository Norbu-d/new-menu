import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";
import { parseCsv, parseMenuCsv, parsePrice, parseShopsCsv } from "../src/onboard/csv.js";
import { defaultPrefix, onboardShop, OnboardError, slugify, weakPin, newPin, newPassword } from "../src/onboard/newShop.js";
import { dropShop, ownerDb } from "./helpers.js";

describe("onboarding sheets", () => {
  it("reads what Excel and Google Sheets write", () => {
    assert.deepEqual(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n\r\n'), [["a", "b"], ["x, y", 'say "hi"']]);
    assert.deepEqual(parseCsv("a;b\n1;2"), [["a", "b"], ["1", "2"]]);
    assert.deepEqual(parseCsv('a,b\n"two\nlines",z'), [["a", "b"], ["two\nlines", "z"]]);
  });

  it("accepts prices the way people type them", () => {
    assert.equal(parsePrice("180"), "180.00");
    assert.equal(parsePrice("Nu. 1,200"), "1200.00");
    assert.equal(parsePrice("Nu 99.5"), "99.50");
    assert.equal(parsePrice("1200/-"), "1200.00");
    for (const bad of ["", "0", "-5", "12.345", "abc", "1e3"]) assert.equal(parsePrice(bad), null, bad);
  });

  it("imports a menu in sheet order, a blank section repeating the one above", () => {
    const s = parseMenuCsv("Section,Dish,Price,Veg\nMains,Ema Datshi,180,yes\n,Phaksha Paa,Nu 280,No\nDrinks,Suja,50,veg\n");
    assert.deepEqual(s.errors, []);
    assert.deepEqual(s.items.map((i) => [i.category, i.name, i.price, i.is_veg]), [
      ["Mains", "Ema Datshi", "180.00", true], ["Mains", "Phaksha Paa", "280.00", false], ["Drinks", "Suja", "50.00", true],
    ]);
  });

  it("reports every problem with its row number and imports nothing", () => {
    const s = parseMenuCsv("section,dish,price,veg\nMains,Ema Datshi,free,yes\nMains,,100,no\nMains,Ema datshi,180,maybe\n");
    assert.equal(s.items.length, 0);
    assert.ok(s.errors.some((e) => e.startsWith("Row 2:") && e.includes("price")));
    assert.ok(s.errors.some((e) => e.startsWith("Row 3:") && e.includes("name is empty")));
    assert.ok(s.errors.some((e) => e.startsWith("Row 4:") && e.includes("yes or no")));
    assert.ok(s.errors.some((e) => e.startsWith("Row 4:") && e.includes("already on row 2")));
    assert.match(parseMenuCsv("dish,price\nX,1").errors[0] ?? "", /Missing column\(s\): section, veg/);
  });

  it("reads the restaurant list", () => {
    const r = parseShopsCsv("Restaurant,Email,Tables,Menu\nAma's Kitchen,a@b.bt,12,ama.csv\n");
    assert.deepEqual(r.errors, []);
    assert.equal(r.shops[0]?.name, "Ama's Kitchen");
    assert.equal(r.shops[0]?.tables, "12");
    assert.equal(r.shops[0]?.line, 2);
  });

  it("makes link names, prefixes and safe secrets", () => {
    assert.equal(slugify("Ama's Kitchen, Thimphu"), "amas-kitchen-thimphu");
    assert.equal(defaultPrefix("Ama's Kitchen Thimphu"), "AKT");
    assert.equal(defaultPrefix("Zomsa"), "ZOM");
    for (const p of ["1111", "1234", "4321", "0000", "6789"]) assert.ok(weakPin(p), p);
    assert.ok(!weakPin("4826"));
    for (let i = 0; i < 50; i++) assert.ok(!weakPin(newPin()));
    assert.match(newPassword(), /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  });
});

describe("onboardShop", () => {
  let app: FastifyInstance;
  const tag = randomBytes(4).toString("hex");
  const slug = `onb-${tag}`;
  const email = `Owner-${tag}@Test.Local`;
  const made: string[] = [];
  const menu = parseMenuCsv("section,dish,price,veg\nMains,Ema Datshi,180,yes\nDrinks,Suja,50,yes\n").items;

  before(async () => { app = await buildServer(); });
  after(async () => { for (const id of made) await dropShop(id); await app.close(); });

  it("creates a working restaurant: owner can sign in, staff PIN set, menu and tables live", async () => {
    const r = await onboardShop(ownerDb, { name: `Onboard Test ${tag}`, slug, ownerEmail: email, tables: 3, menu, pin: "2580" });
    made.push(r.shopId);
    assert.equal(r.status, "created");
    assert.equal(r.ownerEmail, email.toLowerCase());
    assert.equal(r.staffPin, "2580");
    assert.deepEqual(r.menuItems, { added: 2, updated: 0, notInSheet: 0 });
    assert.deepEqual(r.tables, { added: 3, total: 3 });

    const login = await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email, password: r.ownerPassword } });
    assert.equal(login.statusCode, 200, login.body);

    const shop = await ownerDb.shop.findUniqueOrThrow({ where: { id: r.shopId } });
    assert.equal(shop.status, "trial");
    assert.equal(shop.tier, "full");
    assert.match(shop.invoice_prefix, /^OT[A-Z0-9]$/);
    assert.equal(await ownerDb.invoiceCounter.count({ where: { shop_id: r.shopId } }), 1);
    assert.equal(await ownerDb.user.count({ where: { shop_id: r.shopId, role: "worker", pin_hash: { not: null } } }), 1);

    const t1 = await ownerDb.table.findFirstOrThrow({ where: { shop_id: r.shopId, label: "T1" } });
    const page = await app.inject({ method: "GET", url: `/m/${slug}/t/${t1.token}` });
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /Ema Datshi/);
    assert.match(page.body, /Suja/);
  });

  it("re-running updates the menu and adds tables, but never resets logins or QR codes", async () => {
    const id = made[0]!;
    const ownerBefore = await ownerDb.user.findFirstOrThrow({ where: { shop_id: id, role: "owner" } });
    const tokensBefore = (await ownerDb.table.findMany({ where: { shop_id: id }, orderBy: { label: "asc" } })).map((t) => t.token);
    const menu2 = parseMenuCsv("section,dish,price,veg\nMains,Ema Datshi,200,yes\nMains,Kewa Datshi,160,yes\n").items;

    const r = await onboardShop(ownerDb, { name: "ignored on update", slug, ownerEmail: email, tables: 5, menu: menu2 });
    assert.equal(r.status, "updated");
    assert.equal(r.ownerPassword, undefined);
    assert.equal(r.staffPin, undefined);
    assert.deepEqual(r.menuItems, { added: 1, updated: 1, notInSheet: 1 });
    assert.deepEqual(r.tables, { added: 2, total: 5 });

    const ownerAfter = await ownerDb.user.findFirstOrThrow({ where: { shop_id: id, role: "owner" } });
    assert.equal(ownerAfter.password_hash, ownerBefore.password_hash);
    const tokensAfter = (await ownerDb.table.findMany({ where: { shop_id: id, label: { in: ["T1", "T2", "T3"] } }, orderBy: { label: "asc" } })).map((t) => t.token);
    assert.deepEqual(tokensAfter, tokensBefore);
    const ema = await ownerDb.menuItem.findFirstOrThrow({ where: { shop_id: id, name: "Ema Datshi" } });
    assert.equal(ema.price.toFixed(2), "200.00");
    assert.ok(await ownerDb.menuItem.findFirst({ where: { shop_id: id, name: "Suja", deleted_at: null } }), "dishes not in the sheet are left alone");
  });

  it("refuses an email that already owns another restaurant, and a slug owned by someone else", async () => {
    await assert.rejects(onboardShop(ownerDb, { name: "Second", slug: `onb2-${tag}`, ownerEmail: email }), (e: unknown) => e instanceof OnboardError && /already owns/.test(e.message));
    await assert.rejects(onboardShop(ownerDb, { name: "Clash", slug, ownerEmail: `other-${tag}@test.local` }), (e: unknown) => e instanceof OnboardError && /already exists with owner/.test(e.message));
    assert.equal(await ownerDb.shop.count({ where: { slug: `onb2-${tag}` } }), 0);
  });

  it("checks inputs before writing anything", async () => {
    const bad = [
      { name: "x", ownerEmail: "a@b.bt" },
      { name: "Fine Name", ownerEmail: "not-an-email" },
      { name: "Fine Name", ownerEmail: `g-${tag}@b.bt`, gstRegistered: true },
      { name: "Fine Name", ownerEmail: `p-${tag}@b.bt`, pin: "1234" },
      { name: "Fine Name", ownerEmail: `s-${tag}@b.bt`, slug: "Bad Slug!" },
    ];
    for (const input of bad) await assert.rejects(onboardShop(ownerDb, input), OnboardError, JSON.stringify(input));
  });
});

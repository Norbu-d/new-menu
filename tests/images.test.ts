import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import sharp from "sharp";
import { buildServer } from "../src/server.js";
import { prisma } from "../src/db/client.js";
import { resetRateLimits } from "../src/lib/ratelimit.js";
import { addTable, createShop, dropShop, ownerDb, type Fixture } from "./helpers.js";

let app: FastifyInstance;
let A: Fixture;
let B: Fixture;
let ownerA = "";
let ownerB = "";
let workerA = "";
let tableA: { token: string };
let camera: Buffer; // a big camera-style JPEG with GPS location in it

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const cookieOf = (res: LightMyRequestResponse, name: string) =>
  (res.cookies as { name: string; value: string }[]).find((c) => c.name === name)!.value;
const put = (url: string, token: string, body: Buffer | string, type = "image/jpeg") =>
  app.inject({ method: "PUT", url, headers: { ...bearer(token), "content-type": type }, payload: body });
const menuPage = async () => (await app.inject({ method: "GET", url: `/m/${A.slug}/t/${tableA.token}` })).body;

before(async () => {
  A = await createShop("1111");
  B = await createShop("2222");
  tableA = await addTable(A.shopId, "T1");
  camera = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: { r: 200, g: 90, b: 40 } } })
    .jpeg({ quality: 90 })
    .withExif({ IFD0: { Make: "TestPhone", Model: "X" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "27/1 28/1 0/1", GPSLongitudeRef: "E", GPSLongitude: "89/1 38/1 0/1" } })
    .toBuffer();
  app = await buildServer();
  await app.ready();
  const login = async (f: Fixture) =>
    (await app.inject({ method: "POST", url: "/auth/owner/login", payload: { email: f.ownerEmail, password: f.ownerPassword } })).json().access_token as string;
  ownerA = await login(A);
  ownerB = await login(B);
  const reg = await app.inject({ method: "POST", url: "/auth/devices", headers: bearer(ownerA), payload: { label: "Kitchen" } });
  workerA = (await app.inject({ method: "POST", url: "/auth/staff/pin", cookies: { dv: cookieOf(reg, "dv") }, payload: { pin: A.pin } })).json().access_token;
});
beforeEach(() => resetRateLimits());
after(async () => {
  await app.close();
  await dropShop(A.shopId);
  await dropShop(B.shopId);
  await prisma.$disconnect();
  await ownerDb.$disconnect();
});

describe("dish photos", () => {
  it("re-encodes an upload small, as WebP, with the GPS location and camera details removed", async () => {
    assert.ok((await sharp(camera).metadata()).exif, "the test photo really carries EXIF");
    const r = await put(`/owner/menu/${A.itemId}/photo`, ownerA, camera);
    assert.equal(r.statusCode, 200, r.body);
    const id = r.json().item.photo_id as string;
    assert.match(id, /^[0-9a-f-]{36}$/);

    const img = await app.inject({ method: "GET", url: `/m/${A.slug}/img/${id}` });
    assert.equal(img.statusCode, 200);
    assert.equal(img.headers["content-type"], "image/webp");
    assert.match(String(img.headers["cache-control"]), /immutable/);
    const meta = await sharp(img.rawPayload).metadata();
    assert.equal(meta.format, "webp");
    assert.ok(meta.width! <= 720 && meta.height! <= 540, `${meta.width}x${meta.height}`);
    assert.equal(meta.exif, undefined);
    assert.ok(img.rawPayload.length < 60_000, `${img.rawPayload.length} bytes`);

    assert.ok((await menuPage()).includes(`/m/${A.slug}/img/${id}?w=400`), "the menu shows a small copy of the owner's photo");
    for (let i = 0; i < 2; i++) { // made once, then served from memory
      const small = await app.inject({ method: "GET", url: `/m/${A.slug}/img/${id}?w=400` });
      assert.equal((await sharp(small.rawPayload).metadata()).width, 400);
      assert.ok(small.rawPayload.length < img.rawPayload.length);
      assert.equal((await app.inject({ method: "GET", url: `/m/${B.slug}/img/${id}?w=400` })).statusCode, 404, "another shop's address never serves it");
    }
  });

  it("replaces the old photo, and removing it goes back to no photo", async () => {
    const first = (await put(`/owner/menu/${A.itemId}/photo`, ownerA, camera)).json().item.photo_id as string;
    const second = (await put(`/owner/menu/${A.itemId}/photo`, ownerA, camera)).json().item.photo_id as string;
    assert.notEqual(first, second);
    assert.equal((await app.inject({ method: "GET", url: `/m/${A.slug}/img/${first}` })).statusCode, 404);

    const del = await app.inject({ method: "DELETE", url: `/owner/menu/${A.itemId}/photo`, headers: bearer(ownerA) });
    assert.equal(del.statusCode, 204);
    assert.equal((await ownerDb.menuItem.findUniqueOrThrow({ where: { id: A.itemId } })).photo_id, null);
    assert.equal((await app.inject({ method: "GET", url: `/m/${A.slug}/img/${second}` })).statusCode, 404);
    assert.equal(await ownerDb.image.count({ where: { shop_id: A.shopId, kind: "dish" } }), 0);
  });

  it("refuses files that are not pictures, a missing body, and anything too large", async () => {
    const fake = await put(`/owner/menu/${A.itemId}/photo`, ownerA, "this is not a picture at all");
    assert.equal(fake.statusCode, 400);
    assert.match(fake.json().error.message, /could not read that picture/);
    const json = await app.inject({ method: "PUT", url: `/owner/menu/${A.itemId}/photo`, headers: bearer(ownerA), payload: { a: 1 } });
    assert.equal(json.statusCode, 400);
    const big = await put(`/owner/menu/${A.itemId}/photo`, ownerA, Buffer.alloc(13 * 1024 * 1024, 1));
    assert.equal(big.statusCode, 413);
  });

  it("is for the owner only, and one shop can never load another shop's photo", async () => {
    assert.equal((await put(`/owner/menu/${A.itemId}/photo`, workerA, camera)).statusCode, 403);
    // Shop B cannot attach a photo to shop A's dish.
    assert.equal((await put(`/owner/menu/${A.itemId}/photo`, ownerB, camera)).statusCode, 404);

    const id = (await put(`/owner/menu/${A.itemId}/photo`, ownerA, camera)).json().item.photo_id as string;
    assert.equal((await app.inject({ method: "GET", url: `/m/${B.slug}/img/${id}` })).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: `/m/no-such-shop/img/${id}` })).statusCode, 404);
  });
});

describe("logo, cover and descriptions", () => {
  it("shows the logo and cover on the menu, keeps one of each, and removes them", async () => {
    const logo = await put("/owner/shop/logo", ownerA, await sharp({ create: { width: 900, height: 600, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer(), "image/png");
    assert.equal(logo.statusCode, 200, logo.body);
    const cover1 = (await put("/owner/shop/cover", ownerA, camera)).json().cover as string;
    const cover2 = (await put("/owner/shop/cover", ownerA, camera)).json().cover as string;
    assert.notEqual(cover1, cover2);
    assert.equal(await ownerDb.image.count({ where: { shop_id: A.shopId, kind: "cover" } }), 1);

    const shop = (await app.inject({ method: "GET", url: "/owner/shop", headers: bearer(ownerA) })).json();
    assert.equal(shop.branding.logo, logo.json().logo);
    assert.equal(shop.branding.cover, cover2);
    const meta = await sharp((await app.inject({ method: "GET", url: logo.json().logo })).rawPayload).metadata();
    assert.ok(meta.width! <= 320 && meta.hasAlpha, "logo is small and keeps its transparent background");

    const page = await menuPage();
    assert.ok(page.includes(`class="logo" src="${logo.json().logo}"`));
    assert.ok(page.includes(`class="hero-cover" src="${cover2}?w=800"`));

    assert.equal((await app.inject({ method: "DELETE", url: "/owner/shop/cover", headers: bearer(ownerA) })).statusCode, 204);
    assert.ok(!(await menuPage()).includes('class="hero-cover"'));
  });

  it("saves a short description, shows it to guests, and clears it when emptied", async () => {
    const patch = (description: string) => app.inject({ method: "PATCH", url: `/owner/menu/${A.itemId}`, headers: bearer(ownerA), payload: { description } });
    assert.equal((await patch("Cheese & chilli <b>stew</b>")).statusCode, 200);
    const page = await menuPage();
    assert.ok(page.includes(`<p class="ds">Cheese &amp; chilli &lt;b&gt;stew&lt;/b&gt;</p>`), "escaped, never raw HTML");
    assert.equal((await patch("x".repeat(201))).statusCode, 400);
    assert.equal((await patch("")).json().item.description, null);
  });
});

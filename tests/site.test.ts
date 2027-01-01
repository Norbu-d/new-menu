import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";
import { prisma } from "../src/db/client.js";
import { config } from "../src/config.js";

let app: FastifyInstance;
before(async () => {
  app = await buildServer();
});
after(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe("landing page", () => {
  it("serves the page at / with a strict CSP and no inline script", async () => {
    const res = await app.inject({ method: "GET", url: "/" });
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers["content-type"]), /^text\/html/);
    const csp = String(res.headers["content-security-policy"]);
    assert.match(csp, /script-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-inline/);
    assert.match(res.body, /<script src="\/site\/site\.js" defer><\/script>/);
    assert.doesNotMatch(res.body, /<script(?! src="| type="application\/ld\+json")|<style|style="/);
  });

  it("keeps Owner login in the top bar on phones", async () => {
    const page = (await app.inject({ method: "GET", url: "/" })).body;
    const bar = /<header class="nav"[\s\S]*?<\/header>/.exec(page)![0];
    const link = /<a class="([^"]*)" href="\/owner\/">Owner login<\/a>/.exec(bar);
    assert.ok(link, "the top bar links to the owner login");
    assert.ok(!link[1]!.split(" ").includes("hide-s"), "hide-s hides it on phones");
  });

  it("links the owner dashboard to the staff page, in the sidebar and under More", async () => {
    const page = (await app.inject({ method: "GET", url: "/owner/" })).body;
    assert.equal(page.match(/<a [^>]*href="\/staff\/" data-staff hidden>/g)?.length, 2);
  });

  it("serves its assets, and every dish photo it shows exists", async () => {
    for (const [url, type] of [["/site/site.css", "text/css"], ["/site/site.js", "application/javascript"], ["/site/mark.svg", "image/svg+xml"]]) {
      const r = await app.inject({ method: "GET", url: url! });
      assert.equal(r.statusCode, 200, url);
      assert.ok(String(r.headers["content-type"]).startsWith(type!), url);
    }
    const page = (await app.inject({ method: "GET", url: "/" })).body;
    const photos = [...new Set([...page.matchAll(/src="(\/img\/dish\/[a-z-]+\.jpg)"/g)].map((m) => m[1]!))];
    assert.ok(photos.length >= 10);
    for (const p of photos) assert.equal((await app.inject({ method: "GET", url: p })).statusCode, 200, p);
  });
});

describe("search engines", () => {
  const get = (url: string) => app.inject({ method: "GET", url });

  it("writes the site's own address from the settings, and no placeholder is left", async () => {
    const page = (await get("/")).body;
    assert.doesNotMatch(page, /\{\{/);
    assert.ok(page.includes(`<link rel="canonical" href="${config.PUBLIC_BASE_URL}/">`));
    const graph = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(page)![1]!)["@graph"] as { "@type": string; name: string; url: string }[];
    assert.deepEqual(graph.map((g) => [g["@type"], g.name, g.url]), [
      ["WebSite", "Menu QR Bhutan", `${config.PUBLIC_BASE_URL}/`],
      ["Organization", "Menu QR Bhutan", `${config.PUBLIC_BASE_URL}/`],
    ]);
  });

  it("serves every icon and picture the page names", async () => {
    const page = (await get("/")).body;
    const named = [...page.matchAll(/(?:href|src|content)="([^"]+\.(?:ico|png|svg))"|"logo":"([^"]+)"/g)].map((m) => (m[1] ?? m[2])!.replace(config.PUBLIC_BASE_URL, ""));
    assert.ok(named.length >= 7);
    for (const url of new Set(named)) {
      const r = await get(url);
      assert.equal(r.statusCode, 200, url);
      assert.match(String(r.headers["content-type"]), /^image\//, url);
    }
  });

  it("offers search results a PNG or ICO icon only: Google does not list SVG as supported", async () => {
    const icons = [...(await get("/")).body.matchAll(/<link rel="icon" href="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(icons, ["/site/icon-96.png", "/favicon.ico"]);
  });

  it("lists only the landing page, and lets crawlers open private pages to see their noindex", async () => {
    const robots = await get("/robots.txt");
    assert.doesNotMatch(robots.body, /Disallow/);
    assert.ok(robots.body.includes(`Sitemap: ${config.PUBLIC_BASE_URL}/sitemap.xml`));
    const map = await get("/sitemap.xml");
    assert.deepEqual([...map.body.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]), [`${config.PUBLIC_BASE_URL}/`]);
  });

  it("keeps every other address out of search results, known or not", async () => {
    for (const url of ["/", "/?utm=x", "/site/share.png", "/img/dish/ema-datshi.jpg", "/robots.txt", "/sitemap.xml", "/favicon.ico"]) {
      assert.equal((await get(url)).headers["x-robots-tag"], undefined, url);
    }
    const token = "AAAAAAAAAAAAAAAAAAAA";
    for (const url of ["/owner/", "/staff/", "/admin/", "/credits", "/health", `/q/${token}`, `/m/some-shop/t/${token}`, `/p/some-shop/${token}`, `/p/some-shop/screen/${token}`, "/order/none", "/nowhere", "/sites", "/robots.txt/x"]) {
      assert.equal((await get(url)).headers["x-robots-tag"], "noindex, nofollow", url);
    }
  });
});

describe("opening a page again", () => {
  it("answers an unchanged file with an empty 304, and a changed one in full", async () => {
    for (const url of ["/", "/staff/app.js", "/owner/app.css", "/admin/app.js"]) {
      const first = await app.inject({ method: "GET", url });
      const etag = String(first.headers.etag);
      assert.match(etag, /^W\/"[\w-]{22}"$/);
      const again = await app.inject({ method: "GET", url, headers: { "if-none-match": etag } });
      assert.equal(again.statusCode, 304);
      assert.equal(again.body, "");
      assert.equal((await app.inject({ method: "GET", url, headers: { "if-none-match": 'W/"old"' } })).statusCode, 200);
    }
  });
});

describe("health checks", () => {
  it("answers /health/live without a database query, so Render's checks let the database sleep", async () => {
    const seen: string[] = [];
    const orig = prisma.$queryRaw.bind(prisma);
    (prisma as unknown as { $queryRaw: unknown }).$queryRaw = (...a: unknown[]) => { seen.push("query"); return (orig as (...x: unknown[]) => unknown)(...a); };
    try {
      const live = await app.inject({ method: "GET", url: "/health/live" });
      assert.equal(live.statusCode, 200);
      assert.deepEqual(live.json(), { status: "ok" });
      assert.deepEqual(seen, [], "no database query");
      const full = await app.inject({ method: "GET", url: "/health" });
      assert.equal(full.json().db, "ok");
      assert.deepEqual(seen, ["query"], "/health still checks the database");
    } finally {
      (prisma as unknown as { $queryRaw: unknown }).$queryRaw = orig;
    }
  });
});

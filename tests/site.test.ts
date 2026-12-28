import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";
import { prisma } from "../src/db/client.js";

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
    assert.doesNotMatch(res.body, /<script>|<style|style="/);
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

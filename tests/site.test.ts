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

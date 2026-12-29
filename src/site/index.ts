import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { config } from "../config.js";
import { serveStatic } from "../lib/static.js";

const FILES = [
  "index.html", "site.css", "site.js", "logo.svg", "logo-wide.svg", "mark.svg", "icon.svg",
  "icon-96.png", "apple-touch-icon.png", "logo-512.png", "share.png",
];

/** The only addresses search engines may list. Everything else gets a noindex header, so a new page is
 *  private by default instead of by remembering to. */
export const SEARCHABLE: RegExp[] = [/^\/$/, /^\/site\//, /^\/img\/dish\//, /^\/(robots\.txt|sitemap\.xml|favicon\.ico)$/];

/** Register BEFORE any route plugin. Judged on the path that was asked for, so an unknown address is covered too. */
export function registerSearchPrivacy(app: FastifyInstance): void {
  app.addHook("onRequest", async (req, reply) => {
    const path = req.url.split("?", 1)[0]!;
    if (!SEARCHABLE.some((re) => re.test(path))) reply.header("x-robots-tag", "noindex, nofollow");
  });
}

/** The public landing page at /, for restaurant owners deciding whether to try Menu QR. Static: no data, no login. */
export async function siteRoutes(app: FastifyInstance): Promise<void> {
  const base = config.PUBLIC_BASE_URL;
  serveStatic(app, "/site", FILES, { indexAt: "/", base });

  const favicon = readFileSync(new URL("../../public/site/favicon.ico", import.meta.url));
  app.get("/favicon.ico", async (_req, reply) =>
    reply.header("content-type", "image/x-icon").header("cache-control", "public, max-age=86400").header("x-content-type-options", "nosniff").send(favicon),
  );

  // Nothing is disallowed here on purpose: a search engine has to open a private page to see its noindex
  // header. A blocked address can still be listed when another site links to it.
  app.get("/robots.txt", async (_req, reply) =>
    reply.header("content-type", "text/plain; charset=utf-8").send(`User-agent: *\nAllow: /\n\nSitemap: ${base}/sitemap.xml\n`),
  );
  app.get("/sitemap.xml", async (_req, reply) =>
    reply
      .header("content-type", "application/xml; charset=utf-8")
      .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${base}/</loc></url></urlset>\n`),
  );
}

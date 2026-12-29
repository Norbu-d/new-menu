import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";

/**
 * Serves a small fixed set of files from public/<dir>/ (staff and owner PWAs and the landing page: no
 * framework, no build step). `indexAt` serves index.html at another path (the landing page lives at /);
 * `base` is the site's own address, written where index.html says {{base}}. Files are read once at startup, or on every request in development so UI edits show at once. Browsers ask each
 * time (no-cache), but an unchanged file is answered with an empty 304, so opening a page again costs no data. Paths resolve the same from src/ (tsx) and dist/ (compiled).
 */
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  webmanifest: "application/manifest+json",
  svg: "image/svg+xml",
  png: "image/png",
  ico: "image/x-icon",
};

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; " +
  "manifest-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

const etagOf = (body: Buffer) => `W/"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`;

export function serveStatic(app: FastifyInstance, prefix: "/staff" | "/owner" | "/admin" | "/site", files: string[], opts: { indexAt?: string; base?: string } = {}): void {
  const dir = new URL(`../../public${prefix}/`, import.meta.url);
  if (!opts.indexAt) app.get(prefix, async (_req, reply) => reply.redirect(`${prefix}/`, 301));
  for (const f of files) {
    const file = new URL(f, dir);
    const read = () => {
      const body = readFileSync(file);
      return opts.base && f === "index.html" ? Buffer.from(body.toString("utf8").replaceAll("{{base}}", opts.base)) : body;
    };
    const cached = read();
    const cachedTag = etagOf(cached);
    const live = process.env.NODE_ENV === "development";
    const type = TYPES[f.split(".").pop() ?? ""] ?? "application/octet-stream";
    const route = f === "index.html" ? (opts.indexAt ?? `${prefix}/`) : `${prefix}/${f}`;
    app.get(route, async (req, reply) => {
      const body = live ? read() : cached;
      const etag = live ? etagOf(body) : cachedTag;
      reply
        .header("etag", etag)
        .header("cache-control", "no-cache")
        .header("content-security-policy", CSP)
        .header("referrer-policy", "same-origin")
        .header("x-content-type-options", "nosniff");
      if (String(req.headers["if-none-match"] ?? "").split(/\s*,\s*/).includes(etag)) return reply.status(304).send();
      return reply.header("content-type", type).send(body);
    });
  }
}

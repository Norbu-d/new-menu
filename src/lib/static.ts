import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";

/**
 * Serves a small fixed set of files from public/<dir>/ (staff and owner PWAs and the landing page: no
 * framework, no build step). `indexAt` serves index.html at another path (the landing page lives at /). Files are read once at startup, or on every request in development so UI edits show at once. Paths resolve the same from src/ (tsx) and dist/ (compiled).
 */
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  webmanifest: "application/manifest+json",
  svg: "image/svg+xml",
};

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; " +
  "manifest-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

export function serveStatic(app: FastifyInstance, prefix: "/staff" | "/owner" | "/admin" | "/site", files: string[], opts: { indexAt?: string } = {}): void {
  const dir = new URL(`../../public${prefix}/`, import.meta.url);
  if (!opts.indexAt) app.get(prefix, async (_req, reply) => reply.redirect(`${prefix}/`, 301));
  for (const f of files) {
    const file = new URL(f, dir);
    const cached = readFileSync(file);
    const live = process.env.NODE_ENV === "development";
    const type = TYPES[f.split(".").pop() ?? ""] ?? "application/octet-stream";
    const route = f === "index.html" ? (opts.indexAt ?? `${prefix}/`) : `${prefix}/${f}`;
    app.get(route, async (_req, reply) =>
      reply
        .header("content-type", type)
        .header("cache-control", "no-cache")
        .header("content-security-policy", CSP)
        .header("referrer-policy", "same-origin")
        .header("x-content-type-options", "nosniff")
        .send(live ? readFileSync(file) : cached),
    );
  }
}

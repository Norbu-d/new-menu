import type { FastifyInstance } from "fastify";
import { serveStatic } from "../lib/static.js";

/** The public landing page at /, for restaurant owners deciding whether to try MenuQR. Static: no data, no login. */
export async function siteRoutes(app: FastifyInstance): Promise<void> {
  serveStatic(app, "/site", ["index.html", "site.css", "site.js", "mark.svg"], { indexAt: "/" });
}

import type { FastifyInstance } from "fastify";
import { serveStatic } from "../lib/static.js";

/** Staff PWA shell (public/staff). */
export async function staffUiRoutes(app: FastifyInstance): Promise<void> {
  serveStatic(app, "/staff", ["index.html", "app.js", "pickup.js", "phone.js", "app.css", "sw.js", "manifest.webmanifest", "icon.svg", "icon-192.png", "icon-512.png", "icon-maskable.png", "icon-apple.png"]);
}

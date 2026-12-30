import { randomBytes } from "node:crypto";
import type { FastifyReply } from "fastify";

/** Escape for HTML text and double-quoted attributes. Every dynamic string goes through this. */
export function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** JSON safe to embed inside <script>. */
export function jsonForScript(v: unknown): string {
  return JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

export const newNonce = (): string => randomBytes(16).toString("base64");

/**
 * `refreshSeconds` reloads the page only for guests without JavaScript; pages that use it bring their own
 * script, because a reload with no connection would replace the page with the browser's error page.
 *
 * Shared page shell for customer pages: system fonts, inline CSS, no external requests (D-12).
 * The table token is in the URL path, so no-referrer keeps it from leaking to other sites.
 */
export function sendPage(
  reply: FastifyReply,
  p: { title: string; css: string; body: string; nonce: string; status?: number; refreshSeconds?: number; worker?: boolean },
): FastifyReply {
  const refresh = p.refreshSeconds ? `<noscript><meta http-equiv="refresh" content="${p.refreshSeconds}"></noscript>` : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#FFFFFF">${p.worker ? HOME_SCREEN : ""}${refresh}
<title>${esc(p.title)}</title><style>${BASE_CSS}${p.css}</style></head><body>${p.body}</body></html>`;
  return reply
    .status(p.status ?? 200)
    .header("content-type", "text/html; charset=utf-8")
    .header("cache-control", "no-store")
    .header("referrer-policy", "no-referrer")
    .header("x-content-type-options", "nosniff")
    .header(
      "content-security-policy",
      `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${p.nonce}'; connect-src 'self'; ` +
        `img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'${p.worker ? "; worker-src 'self'" : ""}`,
    )
    .send(html);
}

/** iPhones allow notifications only for a page opened as an app from the Home Screen (iOS 16.4 and later). */
const HOME_SCREEN = `<meta name="apple-mobile-web-app-capable" content="yes"><link rel="apple-touch-icon" href="/ring/icon.png">`;

const BASE_CSS = `:root{--red:#E5252A;--red-d:#C41C21;--red-soft:#FDECEC;--ink:#141417;--ink2:#3A3A42;--muted:#6B6B75;--line:#EDEDF0;--soft:#F5F5F7;--leaf:#16A34A;--ease:cubic-bezier(.2,.8,.2,1);
--font:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--display:"Segoe UI Variable Display","SF Pro Display","Segoe UI",Roboto,system-ui,sans-serif;color-scheme:light}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;min-height:100vh;font:16px/1.45 var(--font);color:var(--ink);background:#fff;-webkit-tap-highlight-color:transparent;-webkit-font-smoothing:antialiased}
main{max-width:792px;margin:0 auto;padding:0 16px 120px}h1,h2{font-family:var(--display)}
.muted{color:var(--muted);font-size:.875rem}
.card{background:#fff;border:1px solid var(--line);border-radius:20px;padding:16px;margin:12px 0;box-shadow:0 6px 18px rgba(20,20,23,.05)}
.btn{font:700 1rem var(--display);border:0;border-radius:999px;padding:13px 22px;background:var(--red);color:#fff;cursor:pointer;text-decoration:none;display:inline-block;text-align:center;box-shadow:0 10px 22px rgba(229,37,42,.32);transition:transform .15s var(--ease),background .2s}
.btn:hover{background:var(--red-d)}.btn:active{transform:scale(.97)}.btn:disabled{opacity:.5}.btn.ghost{background:#fff;color:var(--ink);box-shadow:none;border:1px solid var(--line)}
a{color:var(--red-d)}.num{font-variant-numeric:tabular-nums}
:focus-visible{outline:3px solid rgba(229,37,42,.45);outline-offset:2px}
.msg{max-width:420px;margin:16vh auto 0;text-align:center;padding:0 20px}
.msg .plate{width:88px;height:88px;border-radius:28px;margin:0 auto 20px;background:linear-gradient(135deg,#1B1B21,#2B2B33);display:grid;place-items:center;box-shadow:0 16px 34px rgba(20,20,23,.25);font:italic 900 2.2rem var(--display);color:var(--red);transform:rotate(-6deg)}
.msg h1{font:italic 900 1.6rem var(--display);margin:0 0 8px;letter-spacing:-.02em}.msg p{color:var(--muted);margin:0}`;

export function errorPage(reply: FastifyReply, status: number, title: string, message: string): FastifyReply {
  return sendPage(reply, {
    status,
    title,
    nonce: newNonce(),
    css: "",
    body: `<div class="msg"><div class="plate" aria-hidden="true">!</div><h1>${esc(title)}</h1><p>${esc(message)}</p></div>`,
  });
}

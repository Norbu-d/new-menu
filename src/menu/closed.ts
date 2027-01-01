import type { FastifyReply } from "fastify";
import type { Shop } from "@prisma/client";
import type { Tx } from "../db/tenant.js";
import { AppError } from "../lib/errors.js";
import { esc, newNonce, sendPage } from "../lib/html.js";
import type { SessionView } from "../orders/sessionView.js";
import { MENU_CSS, renderBill } from "./render.js";

/**
 * Closed by the staff from the order board (D-43): guests cannot order from any QR code, table or pickup.
 * Everything staff do (phone orders, counter sales, open bills) goes on as usual. Not the same as
 * `status = suspended`, which is the operator pausing the whole account. Only the Full plan has the board,
 * so a shop moved to a smaller plan while closed is not stuck closed.
 */
export const isClosed = (shop: Pick<Shop, "tier" | "closed_at">): boolean => shop.tier === "full" && !!shop.closed_at;

/**
 * Called inside the transaction that places an order, after the replay check: an order that was already
 * in before closing is answered as sent, and one from a menu left open on a phone is refused.
 */
export async function refuseIfClosed(tx: Tx, shopId: string): Promise<void> {
  const shop = await tx.shop.findUniqueOrThrow({ where: { id: shopId }, select: { tier: true, closed_at: true } });
  if (isClosed(shop)) throw new AppError("SHOP_CLOSED", 403, "We are closed now, so this order was not sent. Please ask the staff.");
}

const CSS = `.shut{text-align:center;padding:12vh 4px 20px}.shut h1{font:italic 900 2rem/1.1 var(--display);letter-spacing:-.02em;margin:0 0 10px}.shut h1 em{font-style:inherit;color:var(--red)}
.shut p{color:var(--ink2);margin:0 auto 22px;max-width:340px}.shut .moon{width:88px;height:88px;border-radius:28px;margin:0 auto 22px;display:grid;place-items:center;color:#fff;background:linear-gradient(135deg,#1B1B21,#2B2B33);box-shadow:0 16px 34px rgba(20,20,23,.25)}
.shut .moon svg{width:44px;height:44px}.shut + *{margin-top:0}`;
const MOON = `<div class="moon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/></svg></div>`;

/**
 * What a QR code opens while the shop is closed: no menu, no cart. A guest who ordered before closing
 * still sees what they owe or how their order is doing. `href` is this same page, to look again.
 */
export function closedPage(reply: FastifyReply, a: { shop: Shop; href: string; bill?: SessionView | null; mine?: string; css?: string }): FastifyReply {
  const open = a.bill || a.mine;
  return sendPage(reply, {
    title: `${a.shop.name}, closed`,
    css: MENU_CSS + CSS + (a.css ?? ""),
    nonce: newNonce(),
    body: `<header class="top"><div class="in"><span class="wm">${esc(a.shop.name)}</span></div></header>
<main><section class="shut">${MOON}<h1>We are <em>closed</em> now</h1><p>${open ? "We take no new orders. What you already ordered is below. Please ask the staff if you need anything." : "You cannot order with this QR code until we open again. Kadrinchey la, and see you soon."}</p><a class="btn ghost" href="${esc(a.href)}">Check again</a></section>
${a.mine ?? ""}${a.bill ? renderBill(a.bill, a.shop) : ""}</main>`,
  });
}

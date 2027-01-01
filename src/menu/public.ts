import type { FastifyInstance } from "fastify";
import { prisma } from "../db/client.js";
import { withTenant, type Tx } from "../db/tenant.js";
import { brandingOf } from "../media/images.js";
import { errorPage, newNonce, sendPage } from "../lib/html.js";
import { limitView } from "../lib/ratelimit.js";
import { isHeld } from "../orders/drinksFirst.js";
import { loadSessionView } from "../orders/sessionView.js";
import { billToShow } from "../orders/tableBill.js";
import { closedPage, isClosed } from "./closed.js";
import { ensureCustomerId, findShopBySlug } from "./context.js";
import { renderMenu } from "./render.js";
import { MenuParams } from "./schemas.js";
import { pickupSettings } from "../pickup/orders.js";
import { watchScript } from "../pickup/ring.js";

const DAY = 86_400_000;
const BEST_MS = 10 * 60_000;
const bestCache = new Map<string, { at: number; ids: string[] }>();

/**
 * The three dishes served most in the last 30 days, once a dish has sold a few. Adding up a month of
 * orders was most of the work of opening a busy shop's menu, and the answer barely moves within a
 * day, so each shop's is kept for ten minutes.
 */
export async function bestSellers(tx: Tx, shopId: string): Promise<string[]> {
  const kept = bestCache.get(shopId);
  if (kept && Date.now() - kept.at < BEST_MS) return kept.ids;
  const top = await tx.orderItem.groupBy({
    by: ["item_id"],
    where: { order: { status: "served", created_at: { gte: new Date(Date.now() - 30 * DAY) } } },
    _sum: { qty: true },
    orderBy: { _sum: { qty: "desc" } },
    take: 3,
  });
  const ids = top.filter((t) => (t._sum.qty ?? 0) >= 3).map((t) => t.item_id);
  bestCache.set(shopId, { at: Date.now(), ids });
  return ids;
}

/**
 * GET /m/:slug/t/:token: the page a table's QR code opens. No login.
 * Shows the menu and, if the table already has an open bill, every order on it with the total so far.
 * Scanning does NOT open a session; the first order does (orders/create.ts), so walk-aways leave no
 * empty bills behind.
 */
export async function menuRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /q/:token: what printed QR codes encode. Short URL = sparse QR = scans on a worn sticker.
   * Resolves the shop through a narrow SECURITY DEFINER lookup, then redirects to the menu.
   */
  app.get("/q/:token", async (req, reply) => {
    const token = (req.params as { token?: string }).token ?? "";
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return errorPage(reply, 404, "Table not found", "This QR code is not valid. Please ask the staff.");
    const rows = await prisma.$queryRaw<{ slug: string | null }[]>`SELECT table_slug_by_token(${token}) AS slug`;
    const slug = rows[0]?.slug;
    if (!slug) return errorPage(reply, 404, "Table not found", "This QR code is no longer in use. Please ask the staff.");
    return reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer").redirect(`/m/${encodeURIComponent(slug)}/t/${encodeURIComponent(token)}`, 302);
  });

  app.get("/m/:slug/t/:token", async (req, reply) => {
    const params = MenuParams.safeParse(req.params);
    if (!params.success) return errorPage(reply, 404, "Table not found", "This QR code is not valid. Please ask the staff.");

    const shop = await findShopBySlug(params.data.slug);
    if (!shop) return errorPage(reply, 404, "Not found", "This QR code is not valid. Please ask the staff.");
    if (shop.status === "suspended") {
      return errorPage(reply, 503, shop.name, "Online ordering is not available right now. Please order with the staff.");
    }

    const customerId = ensureCustomerId(req, reply);
    limitView({ deviceId: customerId, ip: req.ip });

    if (isClosed(shop)) {
      const found = await withTenant(shop.id, async (tx) => {
        const table = await tx.table.findUnique({ where: { shop_id_token: { shop_id: shop.id, token: params.data.token } } });
        if (!table || !table.active) return null;
        const open = await billToShow(tx, table.id, customerId);
        const bill = open ? await loadSessionView(tx, open, shop.prices_include_gst) : null;
        // Only to a phone that ordered on it: a bill left open overnight is not for whoever scans next.
        return { bill: bill?.orders.some((o) => o.customer_id === customerId) ? bill : null };
      });
      if (!found) return errorPage(reply, 404, "Table not found", "This QR code is no longer in use. Please ask the staff.");
      return closedPage(reply, { shop, href: req.url, bill: found.bill });
    }

    const data = await withTenant(shop.id, async (tx) => {
      const table = await tx.table.findUnique({ where: { shop_id_token: { shop_id: shop.id, token: params.data.token } } });
      if (!table || !table.active) return null;
      const items = await tx.menuItem.findMany({
        where: { deleted_at: null },
        orderBy: [{ sort_order: "asc" }, { name: "asc" }],
      });
      // Only the full tier stores orders, so only it has a running bill to show.
      const open = shop.tier === "full" ? await billToShow(tx, table.id, customerId) : null;
      const bill = open ? await loadSessionView(tx, open, shop.prices_include_gst) : null;
      // Badges from real data only (full tier only for best sellers: it is the one that stores orders).
      const best = shop.tier === "full" ? await bestSellers(tx, shop.id) : [];
      // New: added in the last 14 days to a menu that is itself over a month old. On a brand-new
      // shop every dish is recent, and calling all of them "New" would say nothing.
      const oldest = items.reduce((m, i) => Math.min(m, i.created_at.getTime()), Date.now());
      const fresh = Date.now() - oldest > 30 * DAY ? items.filter((i) => Date.now() - i.created_at.getTime() < 14 * DAY).map((i) => i.id) : [];
      return { table, items, bill, best, fresh, branding: await brandingOf(tx, shop.slug), calls: shop.tier === "full" && !!(await pickupSettings(tx, shop.id))?.ring_tables };
    });
    if (!data) return errorPage(reply, 404, "Table not found", "This QR code is no longer in use. Please ask the staff.");

    const nonce = newNonce();
    const sentRaw = (req.query as { sent?: unknown }).sent;
    const sent = shop.tier === "sink" && typeof sentRaw === "string" && /^[A-Z0-9]{4}$/.test(sentRaw) ? sentRaw : undefined;
    const foodWaiting = data.bill?.orders.filter((o) => isHeld(o) && o.customer_id === customerId);
    const page = renderMenu({ shop, ...data, nonce, sent, foodWaiting });
    return sendPage(reply, { ...page, body: data.calls ? page.body + watchScript(nonce) : page.body, nonce }); // rings from the menu too (D-33)
  });
}

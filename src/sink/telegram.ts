import { config } from "../config.js";
import { SinkDeliveryError, type OrderSink, type SinkOrder } from "./types.js";

/**
 * The platform's ONE bot, token in server config only. The browser posts the order to our server;
 * our server calls Telegram. If the browser called Telegram itself the token would be in public
 * JavaScript and anyone could take over the bot (the legacy app's mistake, D-15).
 *
 * Shop setup: add the bot to the counter phone's group, then put the group's chat id in Settings.
 */
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function formatTelegram(o: SinkOrder): string {
  const time = o.placed_at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Thimphu" });
  const head = o.test
    ? `<b>Test message</b> from ${esc(o.shop_name)}: orders will arrive here.`
    : `<b>Table ${esc(o.table_label)}</b> · order <b>${esc(o.ref)}</b> · ${time}`;
  const lines = o.lines.map((l) => `${l.qty} × ${esc(l.name)}  <i>Nu ${esc(l.line_total)}</i>${l.note ? `\n    ↳ ${esc(l.note)}` : ""}`);
  const foot = o.test ? "" : `\n<b>Total Nu ${esc(o.total)}</b>\nNot paid. Confirm with the table.`;
  return [head, ...lines].join("\n") + foot;
}

export const telegramSink: OrderSink = {
  async send(target, order) {
    const token = config.TELEGRAM_BOT_TOKEN;
    if (!token) throw new SinkDeliveryError("telegram not configured on this server");
    if (!/^-?\d{1,20}$|^@[A-Za-z0-9_]{5,32}$/.test(target)) throw new SinkDeliveryError("invalid chat id");
    let res: Response;
    try {
      res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: target, text: formatTelegram(order), parse_mode: "HTML", disable_web_page_preview: true }),
        signal: AbortSignal.timeout(6000),
      });
    } catch {
      // Deliberately drop the underlying error: it can carry the request URL, which holds the token.
      throw new SinkDeliveryError("telegram unreachable");
    }
    if (!res.ok) {
      const j = (await res.json().catch(() => null)) as { description?: unknown } | null;
      const why = typeof j?.description === "string" ? j.description.slice(0, 120) : "";
      throw new SinkDeliveryError(`telegram ${res.status}${why ? `: ${why}` : ""}`);
    }
  },
};

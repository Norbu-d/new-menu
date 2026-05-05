const TELEGRAM_BOT_TOKEN = import.meta.env.VITE_TELEGRAM_BOT_TOKEN || "8429904768:AAGj4Kw3VnF_8a52mvObuUmgM7fBNP8liWE";
const TELEGRAM_CHAT_ID = import.meta.env.VITE_TELEGRAM_CHAT_ID || "-1003965631670";

export async function sendOrderToTelegram(tableNumber, cartItems) {
  const orderLines = cartItems.map(item =>
    `  • ${item.name} x${item.quantity} — $${(item.price * item.quantity).toFixed(2)}`
  ).join("\n");

  const total = cartItems.reduce((sum, item) => sum + item.price * item.quantity, 0).toFixed(2);
  const timestamp = new Date().toLocaleString("en-US", { timeZone: "Asia/Thimphu" });

  const message = `
🍽️ *NEW ORDER — Yummy Express*
━━━━━━━━━━━━━━━━━━━
📍 *Table:* ${tableNumber}
🕐 *Time:* ${timestamp}

🛒 *Order Details:*
${orderLines}

━━━━━━━━━━━━━━━━━━━
💰 *Total: $${total}*
━━━━━━━━━━━━━━━━━━━
✅ Please prepare the order for Table ${tableNumber}
  `.trim();

  const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: TELEGRAM_CHAT_ID,
      text: message,
      parse_mode: "Markdown",
    }),
  });

  if (!response.ok) {
    const err = await response.json();
    throw new Error(err.description || "Failed to send order to Telegram");
  }

  return await response.json();
}

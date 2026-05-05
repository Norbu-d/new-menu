# 🍔 Yummy Express — QR Menu System
## Progress & Continuation Guide

---

## 1. Project Overview & Goal

**Yummy Express** is a QR code-based restaurant ordering system for a real shop.

**How it works:**
1. Each table has a printed QR code (e.g., `table=3`)
2. Customer scans the QR with their phone
3. They're taken to the menu app automatically
4. They browse items, add to cart
5. They place order → it sends directly to the restaurant's **Telegram group chat** via a bot
6. Kitchen/staff see the order in Telegram instantly

**Design Reference:** Matches the blue/white mobile UI mockup with cards, category pills, sidebar, and bottom navigation.

---

## 2. Tech Stack

| Tech | Purpose |
|------|---------|
| **Vite + React** | Frontend framework |
| **react-router-dom** | Page routing (/ = scanner, /menu/:table = menu) |
| **html5-qrcode** | In-browser QR code scanning via camera |
| **lucide-react** | Icons |
| **Telegram Bot API** | Order notifications to group chat |
| **qrcode** (Node) | Generating printable QR codes for tables |
| **Google Fonts** | Nunito + Playfair Display |

---

## 3. Files & What They Do

```
yummy-express/
├── index.html                    # Entry HTML
├── vite.config.js                # Vite config
├── package.json                  # Dependencies
├── .env.example                  # Template for bot token + chat ID
├── generate-qr.js                # Script to generate table QR codes
│
└── src/
    ├── main.jsx                  # React entry point
    ├── App.jsx                   # Router setup (/ and /menu/:tableNumber)
    ├── index.css                 # All styles (full app CSS)
    │
    ├── data/
    │   └── menu.js               # All menu items, categories, special offers
    │
    ├── services/
    │   └── telegram.js           # Sends order to Telegram bot API
    │
    └── pages/
        ├── QRScanner.jsx         # QR camera scanner + manual table entry
        └── MenuPage.jsx          # Full menu UI with cart, sidebar, ordering
```

---

## 4. Key Code Highlights

### Telegram Order Sender (`src/services/telegram.js`)
Sends a formatted Markdown message to a Telegram group/channel:
```
🍽️ NEW ORDER — Yummy Express
📍 Table: 3
🕐 Time: 5/5/2026 ...
• Beef Burger x2 — $15.98
• Luxury Pink Cake x1 — $7.99
💰 Total: $23.97
```
Uses `VITE_TELEGRAM_BOT_TOKEN` and `VITE_TELEGRAM_CHAT_ID` from `.env`.

### QR Scanner (`src/pages/QRScanner.jsx`)
- Uses `Html5QrcodeScanner` to access camera
- Parses QR text: supports `table=3` format or plain `3`
- Has manual fallback (enter table number by typing)
- On success → navigates to `/menu/3`

### Menu Page (`src/pages/MenuPage.jsx`)
- Category filter pills (All, Pizza, Burger, Pasta, Dessert, Drinks)
- Search bar
- "Popular Items" and "Special Offers" sections on home
- Add/remove items with quantity controls
- Favourites (heart button)
- Cart drawer from bottom
- Sidebar (hamburger menu)
- Bottom navigation tabs
- Place order → calls `sendOrderToTelegram()`

---

## 5. Setup Instructions

### Step 1: Configure Telegram Bot
1. Message **@BotFather** on Telegram → `/newbot` → get token
2. Add bot to your restaurant Telegram group
3. Message **@userinfobot** in the group to get the chat ID
4. Copy `.env.example` → `.env`:
```
VITE_TELEGRAM_BOT_TOKEN=123456:ABCdef...
VITE_TELEGRAM_CHAT_ID=-1001234567890
```

### Step 2: Run Locally
```bash
cd yummy-express
npm install
npm run dev
# Visit http://localhost:5173
```

### Step 3: Generate QR Codes for Tables
```bash
npm install qrcode   # install qrcode package
node generate-qr.js
# Creates qrcodes/table-1.png through table-10.png
# Print and laminate these for each table!
```

### Step 4: Deploy
```bash
# Build for production
npm run build
# Deploy dist/ folder to Vercel, Netlify, or any static host
```

**For Vercel:**
```bash
npm i -g vercel
vercel --prod
# Add VITE_TELEGRAM_BOT_TOKEN and VITE_TELEGRAM_CHAT_ID in Vercel dashboard
```

---

## 6. What's Remaining / Next Steps

| Feature | Status | Notes |
|---------|--------|-------|
| QR Scanner | ✅ Done | Camera + manual entry |
| Menu UI | ✅ Done | Matches mockup design |
| Cart | ✅ Done | Add/remove, qty controls |
| Telegram Integration | ✅ Done | Needs real bot token |
| QR Code Generator | ✅ Done | Run `generate-qr.js` |
| Table QR Codes printed | ⏳ TODO | Print qrcodes/*.png |
| Telegram bot token set | ⏳ TODO | Add to .env |
| Deployment | ⏳ TODO | Deploy to Vercel/Netlify |
| Item images | ⏳ TODO | Currently using Unsplash — replace with real photos |
| Admin panel | 🔮 Future | Manage menu items |
| Order history | 🔮 Future | Track past orders |
| Payment integration | 🔮 Future | Stripe/cash on delivery |
| Multiple languages | 🔮 Future | English + Dzongkha |

---

## 7. How to Continue in a New Claude Chat

Paste this into the new chat:

---

> I'm building **Yummy Express** — a QR code restaurant ordering system using **Vite + React**.
>
> **Architecture:**
> - `/` → QR scanner (html5-qrcode)
> - `/menu/:tableNumber` → full menu page
> - Order goes to Telegram bot API
>
> **Completed:** QR scanner, full menu UI with categories/search/cart/sidebar, Telegram integration, QR code generator script.
>
> **Tech:** Vite + React, react-router-dom, html5-qrcode, lucide-react, Telegram Bot API
>
> **Next I need help with:** [describe what you want]
>
> Key files:
> - `src/pages/MenuPage.jsx` — main menu with cart
> - `src/pages/QRScanner.jsx` — QR scanner
> - `src/services/telegram.js` — Telegram API
> - `src/data/menu.js` — menu items
> - `src/index.css` — all styles

---

## 8. Shop Info

- **Shop Name:** Yummy Express 🍔
- **Location:** Bhutan (Phuntsholing area)
- **Currency:** USD $ (can change to BTN Nu.)
- **Telegram Group:** Configure via .env file

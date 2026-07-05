# Progress Summary — New Menu

## 1. Project overview and goal
This project is a mobile-friendly restaurant ordering app. Customers scan a table QR code, view the menu, add items to a cart, and send the order directly to Telegram for the kitchen/staff.

## 2. Tech stack
- React + Vite
- react-router-dom
- html5-qrcode
- lucide-react
- Telegram Bot API

## 3. What was completed
- [src/App.jsx](src/App.jsx): Router setup for the scanner page and table-based menu flow.
- [src/pages/QRScanner.jsx](src/pages/QRScanner.jsx): QR camera scanner with manual table entry fallback.
- [src/pages/MenuPage.jsx](src/pages/MenuPage.jsx): Menu UI with categories, search, cart, sidebar, and order placement.
- [src/data/menu.js](src/data/menu.js): Menu items, categories, and offers.
- [src/services/telegram.js](src/services/telegram.js): Sends orders to Telegram.
- [generate-qr.js](generate-qr.js): Generates QR images for tables.

## 4. Important code written
- QR scan flow: reads a QR code, extracts the table number, and redirects to the menu.
- Menu flow: filters items by category/search, manages cart state, and submits orders.
- Telegram integration: formats the order into a message and sends it to a configured chat.

## 5. Remaining / next steps
- Add the real Telegram bot token and chat ID in the environment file.
- Print and place the generated QR codes on tables.
- Deploy the app to Netlify/Vercel.
- Replace placeholder images with real restaurant photos if needed.

## 6. How to continue in a new chat
Use this prompt:

> I’m continuing a React + Vite restaurant ordering app. The current app has QR scanning, a menu page, cart logic, and Telegram order sending. Please help me with [next task].

## 7. Folder structure
```text
src/
  App.jsx
  main.jsx
  index.css
  data/menu.js
  pages/MenuPage.jsx
  pages/QRScanner.jsx
  services/telegram.js
public/
  qr.html
generate-qr.js
package.json
```
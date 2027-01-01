// Local demo of pickup orders beside tables. Uses its own database (qrmenu_pickup) in the project's own
// Docker container, never the live one. Double-click start-demo.cmd, or: node --env-file=.env demo/start.mjs
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";

const SHOP = "demo-kitchen";
const PORT = process.env.PORT ?? "3100";
const root = fileURLToPath(new URL("..", import.meta.url));
const tsx = [process.execPath, "--import", "tsx"];
const page = fileURLToPath(new URL("index.html", import.meta.url));
const open = () => spawn("cmd", ["/c", "start", "", page], { detached: true });
if (await fetch(`http://localhost:${PORT}/health`).then((r) => r.ok, () => false)) {
  console.log("The demo is already running. Opening it.");
  open();
  await wait(1000);
  process.exit(0);
}
const run = (cmd, args, quiet = false) => spawnSync(cmd, args, { cwd: root, stdio: quiet ? "pipe" : "inherit", env: process.env });
if (!/localhost:5433\/qrmenu_pickup\?/.test(process.env.DIRECT_DATABASE_URL ?? "")) {
  console.error("This demo only runs on its own local database. Check .env.");
  process.exit(1);
}
if (run("docker", ["start", "new-menu-db-1"], true).status !== 0) {
  console.error("Docker is not running. Open Docker Desktop, wait until it says it is running, then try again.");
  process.exit(1);
}
for (let i = 0; i < 20 && run("docker", ["exec", "new-menu-db-1", "pg_isready", "-U", "qrmenu"], true).status !== 0; i++) await wait(1000);
run(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], true);
const { PrismaClient } = await import("@prisma/client");
const db = new PrismaClient({ datasourceUrl: process.env.DIRECT_DATABASE_URL });
let shop = await db.shop.findUnique({ where: { slug: SHOP } });
if (!shop) {
  run(tsx[0], [...tsx.slice(1), "prisma/seed.ts"], true);
  shop = await db.shop.findUnique({ where: { slug: SHOP } });
}
if (!(await db.pickupSettings.findUnique({ where: { shop_id: shop.id } }))) {
  const token = () => randomBytes(12).toString("base64url");
  await db.pickupSettings.create({ data: { shop_id: shop.id, enabled: true, ring_tables: true, token: token(), screen_token: token() } });
}
await db.pickupSettings.update({ where: { shop_id: shop.id }, data: { phone_orders: true } });
// The demo's super admin gets a new password and code key at every start; both are only on the links page.
register();
const { saveOperator } = await import("../src/admin/cli.ts");
const ADMIN = "admin@demo-kitchen.test";
const admin = await saveOperator(db, ADMIN, !!(await db.operator.findUnique({ where: { email: ADMIN } })));
const s = await db.pickupSettings.findUnique({ where: { shop_id: shop.id } });
const t1 = await db.table.findFirst({ where: { shop_id: shop.id, label: "T1" } });
await db.$disconnect();

// Phones on the same Wi-Fi need this computer's own address in the QR code, not "localhost".
// Connecting a UDP socket sends nothing; it only shows which address this computer would use.
const lan = await new Promise((done) => {
  const probe = createSocket("udp4");
  probe.on("error", () => done(null));
  probe.connect(53, "1.1.1.1", () => {
    const { address } = probe.address();
    probe.close();
    done(/^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(address) ? address : null);
  });
});
/** Shows the code an authenticator app would show, so the demo needs no phone. */
const CODE_NOW = (secret) => `const bits=[..."${secret}"].map(c=>"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5,"0")).join("");
const key=await crypto.subtle.importKey("raw",new Uint8Array(bits.match(/.{8}/g).map(b=>parseInt(b,2))),{name:"HMAC",hash:"SHA-1"},false,["sign"]);
async function show(){const now=Date.now()/1000,m=new DataView(new ArrayBuffer(8));m.setUint32(4,Math.floor(now/30));const h=new DataView(await crypto.subtle.sign("HMAC",key,m.buffer));
c.textContent=String((h.getUint32(h.getUint8(19)&15)&0x7fffffff)%1e6).padStart(6,"0");n.textContent="new one in "+(30-Math.floor(now%30))+" s"}
show();setInterval(show,1000)`;
const here = `http://localhost:${PORT}`;
const link = (href, title, text) => `<a href="${here}${href}" target="_blank"><b>${title}</b><span>${text}</span></a>`;
writeFileSync(new URL("index.html", import.meta.url), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Pickup demo</title>
<style>body{font:16px/1.5 "Segoe UI",system-ui,sans-serif;max-width:680px;margin:40px auto;padding:0 20px;color:#141417}a{display:block;padding:14px 18px;margin:10px 0;border:1px solid #ddd;border-radius:14px;text-decoration:none;color:inherit}a:hover{border-color:#E5252A}a b{display:block;font-size:1.1rem}a span,p{color:#555}code{background:#f3f3f5;padding:2px 6px;border-radius:6px}</style>
<h1>Pickup demo</h1><p>Made-up restaurant and orders. Nothing here is online.</p>
${link("/staff/", "1. Kitchen and counter board", "First time: sign in once with the owner details below, then PIN <code>4826</code>. The Phone tab is for callers who order ahead.")}
${link(`/p/${SHOP}/screen/${s.screen_token}`, "2. Counter screen", "For a TV. It also shows the QR code to order.")}
${link(`/p/${SHOP}/${s.token}`, "3. Guest: pickup order", "Choose food, type a name, send, then tap Test the ring.")}
${link(`/m/${SHOP}/t/${t1.token}`, "4. Guest: table T1", "The normal table order. Here its phone rings too.")}
${link("/owner/", "5. Owner", "Settings has the pickup choices and the poster to print.")}
${link("/admin/", "6. Super admin", "Turn pickup and the table ring on or off. Every change is written under Activity.")}
<p>Owner: <code>owner@demo-kitchen.test</code> password <code>demo-owner-password</code></p>
<p>Super admin: <code>${admin.email}</code> password <code>${admin.password}</code><br>Code now: <code id="c">...</code> <span id="n"></span><br>On the real page this code is only on your phone. Each code works once.</p>
<script type="module">${CODE_NOW(admin.secret)}</script>
<p>${lan ? `To try with a real phone, join the same Wi-Fi and scan the QR code on the counter screen (${lan}). If Windows asks, allow Node.js on private networks.` : "No Wi-Fi address was found, so phones cannot open the demo right now."}</p>`);
console.log(`\nPickup demo: ${here}\nClose this window to stop it.\n`);
const server = spawn(tsx[0], [...tsx.slice(1), "src/server.ts"], { cwd: root, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, PORT, PUBLIC_BASE_URL: `http://${lan ?? "localhost"}:${PORT}` } });
server.on("exit", (code) => process.exit(code ?? 0));
for (let i = 0; i < 40; i++) {
  await wait(500);
  if (await fetch(`${here}/health`).then((r) => r.ok, () => false)) {
    console.log("Ready.");
    if (!process.argv.includes("--no-open")) open();
    break;
  }
}

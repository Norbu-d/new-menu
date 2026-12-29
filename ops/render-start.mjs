// Start command for hosts with no separate migrate step, such as Render's free plan (D-28).
// 1. Checks the owner role can bypass row-level security (owner login's lookup functions need it).
// 2. Applies migrations as the owner role.
// 3. Enables login for the app role qrmenu_app.
// 4. Starts the server as qrmenu_app, so every RLS policy applies.
// Needs DIRECT_DATABASE_URL (owner) and APP_DB_PASSWORD. DATABASE_URL is built from them when unset.
// Never prints a URL or password.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { directUrl } from "./direct-url.mjs";

const owner = process.env.DIRECT_DATABASE_URL;
const pw = process.env.APP_DB_PASSWORD;
if (!owner || !pw) {
  console.error("render-start: set DIRECT_DATABASE_URL and APP_DB_PASSWORD");
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  const u = new URL(owner);
  u.username = "qrmenu_app";
  u.password = pw;
  u.searchParams.set("connection_limit", "5");
  process.env.DATABASE_URL = u.toString();
}

// The app keeps the address it was given: a pooled one is fine there, every setting lives inside a transaction.
// Everything below runs as the owner, and Neon wants migrations on the direct address.
const direct = directUrl(owner);
if (direct !== owner) console.log("render-start: migrations use Neon's direct address");
process.env.DIRECT_DATABASE_URL = direct;

const db = new PrismaClient({ datasourceUrl: direct });
try {
  const [r] = await db.$queryRaw`SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname = current_user`;
  if (!r || !(r.rolsuper || r.rolbypassrls) || !(r.rolsuper || r.rolcreaterole)) {
    console.error("render-start: the database owner role needs BYPASSRLS and CREATEROLE (row-level security). Use a Neon project, not Render Postgres.");
    process.exit(1);
  }
} finally {
  await db.$disconnect();
}

function run(args) {
  const res = spawnSync(process.execPath, args, { stdio: "inherit", env: process.env });
  if (res.status !== 0) {
    console.error(`render-start: step failed: ${args.join(" ")}`);
    process.exit(res.status ?? 1);
  }
}
run(["node_modules/prisma/build/index.js", "migrate", "deploy"]);
run(["ops/set-app-role-password.mjs"]);

// dist/server.js starts listening only when it is the script being run (tests import it without
// starting it). Run it in this same process, so the small Render instance holds one Node, not two.
const server = new URL("../dist/server.js", import.meta.url);
process.argv[1] = fileURLToPath(server);
await import(server.href);

/**
 * Operator command: make (or reset) the login for the super admin page.
 *
 *   npm run new-admin -- --email you@example.bt           first time
 *   npm run new-admin -- --email you@example.bt --reset   lost the password or the phone: new both, signs out
 *   Add --live for the live app: it asks for the database address, so the live address never has to be
 *   put in .env, where the next `npm test` would run against real restaurants.
 *
 * Without --live it uses DIRECT_DATABASE_URL (the owner role). It asks for a password of your own; press Enter
 * without typing one and it makes one up. It shows a made-up password and the authenticator QR once.
 * Deliberately not on the web: there is no sign-up page and no "forgot password" for this login.
 */
import { PrismaClient } from "@prisma/client";
import QRCode from "qrcode";
import { randomInt } from "node:crypto";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { hashSecret } from "../auth/hash.js";
import { adminPasswordProblem, MIN_ADMIN_PASSWORD } from "./password.js";
import { newTotpSecret, otpauthUrl } from "./totp.js";

/** 24 characters with no look-alikes: about 118 bits. */
export function newAdminPassword(): string {
  const a = "abcdefghjkmnpqrstuvwxyz23456789";
  return Array.from({ length: 6 }, () => Array.from({ length: 4 }, () => a[randomInt(a.length)]).join("")).join("-");
}

export async function saveOperator(db: PrismaClient, rawEmail: string, reset: boolean, own?: string): Promise<{ email: string; password: string; secret: string }> {
  const email = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`"${rawEmail}" is not an email address.`);
  const existing = await db.operator.findUnique({ where: { email } });
  if (existing && !reset) throw new Error(`${email} already has an admin login. Add --reset to replace its password and authenticator code.`);
  if (!existing && reset) {
    const known = (await db.operator.findMany({ select: { email: true } })).map((o) => o.email);
    throw new Error(`${email} has no admin login. ${known.length ? `These do: ${known.join(", ")}` : "Run it again without --reset to make the first one."}`);
  }
  const problem = own ? adminPasswordProblem(own, email) : null;
  if (problem) throw new Error(problem);
  const password = own || newAdminPassword();
  const secret = newTotpSecret();
  const data = { password_hash: await hashSecret(password), totp_secret: secret, totp_last_step: 0n, wrong_codes: 0, locked_until: null, active: true };
  if (existing) {
    await db.$transaction([
      db.operator.update({ where: { email }, data }),
      db.operatorSession.updateMany({ where: { operator_id: existing.id, revoked_at: null }, data: { revoked_at: new Date() } }),
      db.operatorAction.create({ data: { operator_id: existing.id, action: "login_reset" } }), // shows on the Activity page
    ]);
  } else await db.operator.create({ data: { email, ...data } });
  return { email, password, secret };
}

/** Neon's Copy button gives either the bare address or a whole psql command: take the address out of both. */
export function addressIn(pasted: string): string {
  const url = /postgres(?:ql)?:\/\/[^\s'"]+/.exec(pasted)?.[0];
  if (!url || !URL.canParse(url)) throw new Error("That is not a database address. It starts with postgresql:// (Neon: Connect, pooled switched off, show password, Copy).");
  return url;
}

/** Reads one line without showing it: the address holds the database password. */
function askHidden(question: string): Promise<string> {
  process.stdout.write(question);
  const rl = createInterface({ input: process.stdin, output: new Writable({ write: (_c, _e, done) => done() }), terminal: Boolean(process.stdin.isTTY) });
  return new Promise((resolve) => {
    let answer = "";
    rl.once("line", (l) => { answer = l; rl.close(); });
    rl.once("SIGINT", () => rl.close());
    rl.once("close", () => { process.stdout.write("\n"); resolve(answer); });
  });
}

/** Your own password, typed twice and never shown. Empty = make one up. Asked again until it is good enough. */
async function choosePassword(email: string): Promise<string> {
  if (!process.stdin.isTTY) return "";
  console.log(`\nChoose your own password, ${MIN_ADMIN_PASSWORD} or more characters. Nothing shows while you type.\nOr press Enter without typing, and one is made for you.\n`);
  for (;;) {
    const pw = await askHidden("New password: ");
    if (!pw) return "";
    const problem = adminPasswordProblem(pw, email);
    if (problem) console.log(problem);
    else if ((await askHidden("The same password again: ")) === pw) return pw;
    else console.log("Those two were not the same. Try again.");
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const email = args[args.indexOf("--email") + 1];
  if (!args.includes("--email") || !email) throw new Error("Usage: npm run new-admin -- --email you@example.bt [--reset] [--live]");
  const url = args.includes("--live") ? addressIn(await askHidden("Paste the live database address and press Enter (it stays hidden): ")) : process.env.DIRECT_DATABASE_URL;
  if (!url) throw new Error("DIRECT_DATABASE_URL is not set (the owner database role).");
  const own = await choosePassword(email);
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    const r = await saveOperator(db, email, args.includes("--reset"), own).catch((e: { code?: string; name?: string }) => {
      if (e.code === "P2021") throw new Error("This database has no admin page yet: put the update online first.");
      if (e.name === "PrismaClientInitializationError") // could not open a connection: wrong address, wrong password or no internet
        throw new Error("Could not connect. Check the address, and that the internet works.");
      throw e;
    });
    console.log(`Admin login for ${r.email} on ${new URL(url).hostname}\n\n  Password:  ${own ? "the one you chose" : r.password}\n\nScan this with Google Authenticator or a similar app:\n`);
    console.log(await QRCode.toString(otpauthUrl(r.email, r.secret), { type: "terminal", small: true }));
    console.log(`  Or type this key in the app: ${r.secret}\n\n${own ? "The key is" : "Save the password in a password manager now. Neither is"} not shown again.`);
  } finally {
    await db.$disconnect();
  }
}

if (/[\\/]admin[\\/]cli\.[jt]s$/.test(process.argv[1] ?? "")) {
  main().catch((e) => {
    console.error(e instanceof Error ? `\n${e.message}\n` : e);
    process.exitCode = 1;
  });
}

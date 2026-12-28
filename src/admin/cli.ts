/**
 * Operator command: make (or reset) the login for the super admin page.
 *
 *   npm run new-admin -- --email you@example.bt           first time
 *   npm run new-admin -- --email you@example.bt --reset   lost the password or the phone: new both, signs out
 *
 * Needs DIRECT_DATABASE_URL (the owner role) and prints the password and the authenticator QR once.
 * Deliberately not on the web: there is no sign-up page and no "forgot password" for this login.
 */
import { PrismaClient } from "@prisma/client";
import QRCode from "qrcode";
import { randomInt } from "node:crypto";
import { hashSecret } from "../auth/hash.js";
import { newTotpSecret, otpauthUrl } from "./totp.js";

/** 24 characters with no look-alikes: about 118 bits. */
export function newAdminPassword(): string {
  const a = "abcdefghjkmnpqrstuvwxyz23456789";
  return Array.from({ length: 6 }, () => Array.from({ length: 4 }, () => a[randomInt(a.length)]).join("")).join("-");
}

export async function saveOperator(db: PrismaClient, rawEmail: string, reset: boolean): Promise<{ email: string; password: string; secret: string }> {
  const email = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`"${rawEmail}" is not an email address.`);
  const existing = await db.operator.findUnique({ where: { email } });
  if (existing && !reset) throw new Error(`${email} already has an admin login. Add --reset to replace its password and authenticator code.`);
  if (!existing && reset) throw new Error(`${email} has no admin login yet. Run it again without --reset.`);
  const password = newAdminPassword();
  const secret = newTotpSecret();
  const data = { password_hash: await hashSecret(password), totp_secret: secret, totp_last_step: 0n, active: true };
  if (existing) {
    await db.$transaction([
      db.operator.update({ where: { email }, data }),
      db.operatorSession.updateMany({ where: { operator_id: existing.id, revoked_at: null }, data: { revoked_at: new Date() } }),
    ]);
  } else await db.operator.create({ data: { email, ...data } });
  return { email, password, secret };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const email = args[args.indexOf("--email") + 1];
  if (!args.includes("--email") || !email) throw new Error("Usage: npm run new-admin -- --email you@example.bt [--reset]");
  const url = process.env.DIRECT_DATABASE_URL;
  if (!url) throw new Error("DIRECT_DATABASE_URL is not set (the owner database role).");
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    const r = await saveOperator(db, email, args.includes("--reset"));
    console.log(`Admin login for ${r.email}\n\n  Password:  ${r.password}\n\nScan this with Google Authenticator or a similar app:\n`);
    console.log(await QRCode.toString(otpauthUrl(r.email, r.secret), { type: "terminal", small: true }));
    console.log(`  Or type this key in the app: ${r.secret}\n\nSave the password in a password manager now. Neither is shown again.`);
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

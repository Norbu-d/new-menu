import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { burnVerifyTime, randomSecret, sha256, verifySecret } from "../auth/hash.js";
import { assertLoginAllowed, recordLoginFailure, recordLoginSuccess } from "../auth/loginLimit.js";
import { readSignedCookie } from "../auth/sessions.js";
import { prisma } from "../db/client.js";
import { AppError, forbidden, unauthorized } from "../lib/errors.js";

/**
 * The platform operator's login (D-29). Nothing is shared with owner and staff logins: its own table,
 * its own cookie (only sent to /admin) and an opaque session, not a JWT, so an owner or staff token
 * means nothing here and this cookie means nothing there. Password AND authenticator code, always.
 * The code is checked, counted and used up inside the database (admin_use_code), which never gives its
 * secret to this app. A change also needs a code from the last 10 minutes, and a new sign-in ends the one
 * before it (D-34).
 * Accounts are made from the command line only (src/admin/cli.ts).
 */
export const ADMIN_COOKIE = "adm";
const SESSION_SECONDS = 8 * 3600; // and 30 idle minutes, enforced by admin_require() in the database

export type AdminContext = { sid: string; hash: string; email: string };
declare module "fastify" {
  interface FastifyRequest {
    admin?: AdminContext;
  }
}

const Code = z.string().transform((v) => v.replace(/\s/g, "")).pipe(z.string().regex(/^\d{6}$/, "The code has 6 digits"));
const LoginBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(256),
  code: Code,
});

const cookieOpts = { httpOnly: true, secure: "auto" as const, sameSite: "strict" as const, path: "/admin", signed: true };
const signedOut = () => unauthorized("Please sign in again");

/** Database functions raise ADMIN_<CODE>; turn the ones a person can act on into plain errors. */
const DB_ERRORS: Record<string, () => AppError> = {
  SIGNED_OUT: signedOut,
  NOT_FOUND: () => new AppError("NOT_FOUND", 404, "That restaurant or owner was not found."),
  CONFIRM_CODE: () => new AppError("CONFIRM_CODE", 403, "Type a new code from your authenticator app to continue."),
  NOT_FULL: () => new AppError("NOT_FULL", 409, "This works only on the Full plan. Change the plan first."),
  OPEN_BILLS: () => new AppError("OPEN_BILLS", 409, "This restaurant still has open bills or orders. Finish them first, then change the plan."),
  SLUG_TAKEN: () => new AppError("SLUG_TAKEN", 409, "Another restaurant already uses that link name. Type a different one."),
  EMAIL_TAKEN: () => new AppError("EMAIL_TAKEN", 409, "That email already owns a restaurant. One email can own only one, so use a different email."),
};
export function adminDbError(err: unknown): unknown {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2010") {
    const code = /\bADMIN_([A-Z_]+)\b/.exec(String(err.meta?.message ?? err.message))?.[1];
    if (code && DB_ERRORS[code]) return DB_ERRORS[code]();
  }
  return err;
}
export const adminDb = <T>(q: Promise<T>): Promise<T> => q.catch((e) => { throw adminDbError(e); });

function readSession(req: FastifyRequest): { sid: string; hash: string } | null {
  const m = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{32,64})$/.exec(readSignedCookie(req, ADMIN_COOKIE) ?? "");
  return m ? { sid: m[1]!, hash: sha256(m[2]!) } : null;
}

/** The cookie is SameSite=Strict already; this also refuses a write another site's page tries to make. */
function assertSameSite(req: FastifyRequest): void {
  if (req.method === "GET" || req.method === "HEAD") return;
  const origin = req.headers.origin;
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== req.headers.host)) throw forbidden("Cross-site request refused");
}

/** On every /admin route except the page files and the login itself (tests/admin.test.ts checks). */
export async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  reply.header("cache-control", "no-store");
  assertSameSite(req);
  const s = readSession(req);
  if (!s) throw signedOut();
  const [row] = await adminDb(prisma.$queryRaw<{ email: string }[]>`SELECT admin_whoami(${s.sid}::uuid, ${s.hash}) AS email`);
  if (!row) throw signedOut();
  req.admin = { ...s, email: row.email };
}

export function adminOf(req: FastifyRequest): AdminContext {
  if (!req.admin) throw new AppError("GUARD_MISSING", 500, "Something went wrong");
  return req.admin;
}

export async function adminAuthRoutes(app: FastifyInstance): Promise<void> {
  app.post("/admin/api/login", async (req, reply) => {
    reply.header("cache-control", "no-store");
    assertSameSite(req);
    const b = LoginBody.parse(req.body);
    // Counted apart from owner logins, by the same rules (10 wrong per email, 20 per address, 15 min).
    const who = `admin:${b.email}`;
    const from = `admin:${req.ip}`;
    assertLoginAllowed(who, from);
    // One answer for every failure, so it never says which of the three was wrong.
    const refuse = (why: string) => {
      recordLoginFailure(who, from);
      req.log.warn({ why }, "admin login failed");
      return new AppError("INVALID_CREDENTIALS", 401, "Email, password or code is not right. Codes work once: wait for the next one if you just used it. After 5 wrong codes this login pauses for 15 minutes.");
    };

    const [op] = await prisma.$queryRaw<{ id: string; password_hash: string }[]>`
      SELECT id, password_hash FROM admin_login_candidate(${b.email})`;
    if (!op) {
      await burnVerifyTime(b.password);
      throw refuse("unknown email");
    }
    // A code is tried only after the right password, so a stranger cannot use up the five tries.
    if (!(await verifySecret(op.password_hash, b.password))) throw refuse("password");

    const sid = randomUUID();
    const secret = randomSecret();
    const [r] = await prisma.$queryRaw<{ ok: boolean }[]>`
      SELECT admin_open_session(${op.id}::uuid, ${b.code}, ${sid}::uuid, ${sha256(secret)}, ${SESSION_SECONDS}::int) AS ok`;
    if (!r?.ok) throw refuse("right password, but the code was wrong, used before or paused");
    recordLoginSuccess(who);
    reply.setCookie(ADMIN_COOKIE, `${sid}.${secret}`, { ...cookieOpts, maxAge: SESSION_SECONDS });
    req.log.warn({ operator_id: op.id }, "admin signed in");
    const [news] = await prisma.$queryRaw<unknown[]>`SELECT * FROM admin_sign_in_news(${sid}::uuid, ${sha256(secret)})`;
    return { email: b.email, news };
  });

  app.post("/admin/api/logout", async (req, reply) => {
    assertSameSite(req);
    const s = readSession(req);
    if (s) await prisma.$queryRaw`SELECT 1 FROM (SELECT admin_sign_out(${s.sid}::uuid, ${s.hash})) x`;
    reply.clearCookie(ADMIN_COOKIE, { path: "/admin" });
    return reply.status(204).send();
  });

  app.post("/admin/api/confirm", { preHandler: requireAdmin }, async (req) => {
    const a = adminOf(req);
    const { code } = z.object({ code: Code }).parse(req.body);
    const [r] = await adminDb(prisma.$queryRaw<{ ok: boolean }[]>`SELECT admin_confirm(${a.sid}::uuid, ${a.hash}, ${code}) AS ok`);
    if (r?.ok) return { ok: true };
    req.log.warn("admin typed a wrong code");
    throw new AppError("WRONG_CODE", 400, "That code is not right. Codes work once: wait for the next one. After 5 wrong codes you are signed out for 15 minutes.");
  });

  app.get("/admin/api/me", { preHandler: requireAdmin }, async (req) => ({ email: adminOf(req).email }));
}

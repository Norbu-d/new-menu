import type { FastifyInstance } from "fastify";
import { prisma } from "../db/client.js";
import { withTenant } from "../db/tenant.js";
import { AppError } from "../lib/errors.js";
import { burnVerifyTime, verifySecret } from "./hash.js";
import { OwnerLoginBody } from "./schemas.js";
import { issueSession, sendIssued } from "./sessions.js";
import { assertLoginAllowed, recordLoginFailure, recordLoginSuccess } from "./loginLimit.js";

type Candidate = { id: string; shop_id: string; password_hash: string | null };

const badLogin = () => new AppError("INVALID_CREDENTIALS", 401, "Email or password is incorrect");

export async function ownerRoutes(app: FastifyInstance): Promise<void> {
  /** Owner login: email + argon2id password. The only pre-tenant lookup is auth_owner_candidates(). */
  app.post("/auth/owner/login", async (req, reply) => {
    const body = OwnerLoginBody.parse(req.body);
    assertLoginAllowed(body.email, req.ip);

    const candidates = await prisma.$queryRaw<Candidate[]>`
      SELECT id, shop_id, password_hash FROM auth_owner_candidates(${body.email})`;

    if (candidates.length === 0) {
      await burnVerifyTime(body.password);
      recordLoginFailure(body.email, req.ip);
      req.log.info("owner login failed");
      throw badLogin();
    }

    const matches: Candidate[] = [];
    for (const c of candidates) {
      if (await verifySecret(c.password_hash, body.password)) matches.push(c);
    }
    if (matches.length === 0) {
      recordLoginFailure(body.email, req.ip);
      req.log.info({ shop_id: candidates[0]?.shop_id }, "owner login failed");
      throw badLogin();
    }
    if (matches.length > 1) {
      throw new AppError("AMBIGUOUS_ACCOUNT", 409, "This email owns more than one shop. Contact support.");
    }

    const owner = matches[0]!;
    recordLoginSuccess(body.email);
    const issued = await withTenant(owner.shop_id, (tx) =>
      issueSession(tx, { shop_id: owner.shop_id, user_id: owner.id, role: "owner", device_id: null }),
    );
    req.log.info({ shop_id: owner.shop_id, user_id: owner.id }, "owner login");
    return sendIssued(reply, issued);
  });
}

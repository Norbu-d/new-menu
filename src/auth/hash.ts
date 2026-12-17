import argon2 from "argon2";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** argon2id, 64 MB memory, 3 iterations, parallelism 1 (phase-2 spec). For passwords and PINs. */
const ARGON_OPTS = { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 } as const;

export const hashSecret = (plain: string): Promise<string> => argon2.hash(plain, ARGON_OPTS);

export async function verifySecret(hash: string | null | undefined, plain: string): Promise<boolean> {
  if (!hash) return false;
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

// Burned on unknown emails so a miss takes as long as a wrong password (no user enumeration by timing).
let dummyHash: Promise<string> | undefined;
export async function burnVerifyTime(plain: string): Promise<void> {
  dummyHash ??= hashSecret("timing-equaliser-not-a-real-password");
  await verifySecret(await dummyHash, plain);
}

/** 256-bit random secret, URL-safe. */
export const randomSecret = (): string => randomBytes(32).toString("base64url");

/**
 * sha256 for high-entropy machine secrets (refresh tokens, device secrets). argon2 is for
 * low-entropy human secrets; a 256-bit random value cannot be brute-forced, so a fast hash is right.
 */
export const sha256 = (v: string): string => createHash("sha256").update(v).digest("hex");

export function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

import { createHmac, randomBytes } from "node:crypto";

/**
 * Authenticator-app codes (RFC 6238: SHA-1, 6 digits, 30 s), what Google and Microsoft Authenticator use.
 * This side only makes secrets. Checking a code is the database's job (admin_code_step); codeForStep is
 * for the tests and the local demo.
 */
const STEP_MS = 30_000;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function newTotpSecret(): string {
  return [...randomBytes(32)].map((b) => ALPHABET[b & 31]).join(""); // 160 bits, base32
}

function base32Decode(s: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const c of s) {
    value = ((value << 5) | ALPHABET.indexOf(c)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 255);
    }
  }
  return Buffer.from(out);
}

export const stepAt = (now = Date.now()): number => Math.floor(now / STEP_MS);

export function codeForStep(secret: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", base32Decode(secret)).update(msg).digest();
  const at = mac[19]! & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export function otpauthUrl(email: string, secret: string): string {
  return `otpauth://totp/${encodeURIComponent(`QR Menu admin:${email}`)}?secret=${secret}&issuer=${encodeURIComponent("QR Menu admin")}`;
}

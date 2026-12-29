/**
 * Neon's pooled address ("ep-name-pooler.region...") turned into the direct one ("ep-name.region...").
 * Prisma's migrate step holds a lock on one connection for its whole run. Behind the pooler that lock can
 * stay behind on a shared connection, and the next start then waits for it and fails.
 */
export function directUrl(url) {
  const u = new URL(url);
  if (!/^[^.]+-pooler\./.test(u.hostname)) return url;
  u.hostname = u.hostname.replace("-pooler.", ".");
  return u.toString();
}

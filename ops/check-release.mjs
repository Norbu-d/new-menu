// Looks at the live database before a release and changes nothing: every query runs in a read-only
// transaction. Prints one line per check and never the address. Needs DIRECT_DATABASE_URL (owner role):
//   node --env-file=.env.backup ops/check-release.mjs
import { PrismaClient } from "@prisma/client";

if (!process.env.DIRECT_DATABASE_URL) {
  console.error("check-release: DIRECT_DATABASE_URL is not set");
  process.exit(1);
}
const db = new PrismaClient({ datasourceUrl: process.env.DIRECT_DATABASE_URL, log: [] });
let bad = 0;
const say = (ok, text) => { if (!ok) bad++; console.log(`${ok ? "ok  " : "STOP"} ${text}`); };
try {
  const [, role, migrations, ext, size] = await db.$transaction([
    db.$executeRaw`SET TRANSACTION READ ONLY`,
    db.$queryRaw`SELECT (rolsuper OR rolbypassrls) AS bypass, has_database_privilege(current_database(), 'CREATE') AS can_extend, has_schema_privilege('public', 'CREATE') AS can_create FROM pg_roles WHERE rolname = current_user`,
    db.$queryRaw`SELECT migration_name AS name, finished_at IS NOT NULL AS done, rolled_back_at IS NOT NULL AS undone FROM _prisma_migrations ORDER BY started_at`,
    db.$queryRaw`SELECT a.name, a.installed_version AS installed, n.nspname AS schema, coalesce(has_schema_privilege(n.oid, 'USAGE'), false) AS usable
      FROM pg_available_extensions a LEFT JOIN pg_extension e ON e.extname = a.name LEFT JOIN pg_namespace n ON n.oid = e.extnamespace WHERE a.name = 'pgcrypto'`,
    db.$queryRaw`SELECT (SELECT count(*)::int FROM shops) AS shops, (SELECT count(*)::int FROM orders) AS orders, (SELECT count(*)::int FROM orders WHERE status IN ('pending', 'preparing')) AS cooking`,
  ]);
  say(role[0]?.bypass && role[0]?.can_create, "the login is the database owner");
  const failed = migrations.filter((m) => !m.done && !m.undone).map((m) => m.name);
  say(failed.length === 0, failed.length ? `failed migration: ${failed.join(", ")}` : "no failed migration");
  console.log(`     last migration: ${migrations.filter((m) => m.done).at(-1)?.name ?? "none"}`);
  const p = ext[0];
  if (!p) say(false, "pgcrypto is not offered here");
  else if (!p.installed) say(role[0]?.can_extend, "pgcrypto is offered and not installed yet: the update adds it");
  else say(p.usable, `pgcrypto is installed in schema "${p.schema}"${p.usable ? ", and the update can use it there" : ", which this login may not use"}`);
  console.log(`     ${size[0].shops} restaurants, ${size[0].orders} orders, ${size[0].cooking} waiting or cooking now`);
} catch (err) {
  // Only the kind of error: a connection error's text can hold the address.
  say(false, `could not check (${err?.code ?? err?.errorCode ?? err?.name ?? "error"})`);
} finally {
  await db.$disconnect();
}
process.exit(bad ? 1 : 0);

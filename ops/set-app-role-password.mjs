// Enables login for the runtime role qrmenu_app with APP_DB_PASSWORD. Run as the owner role right
// after `prisma migrate deploy` (the migration creates the role NOLOGIN and never holds a password).
// Uses format(%L) so the password is quoted by Postgres itself, never by string concatenation.
import { PrismaClient } from "@prisma/client";

const pw = process.env.APP_DB_PASSWORD ?? "";
if (pw.length < 24) {
  console.error("APP_DB_PASSWORD is missing or shorter than 24 characters");
  process.exit(1);
}
const prisma = new PrismaClient({ datasourceUrl: process.env.DIRECT_DATABASE_URL });
try {
  const [{ sql }] = await prisma.$queryRaw`SELECT format('ALTER ROLE qrmenu_app WITH LOGIN PASSWORD %L', ${pw}::text) AS sql`;
  await prisma.$executeRawUnsafe(sql);
  console.log("qrmenu_app: login enabled");
} finally {
  await prisma.$disconnect();
}

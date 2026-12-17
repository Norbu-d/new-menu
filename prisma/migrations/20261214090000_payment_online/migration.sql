-- Online payments: one method for every bank app, with the app recorded separately.
-- The new enum value is only used by the next migration (Postgres cannot use a value
-- in the same transaction that adds it).
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'online';
ALTER TABLE "table_sessions" ADD COLUMN "payment_app" TEXT;

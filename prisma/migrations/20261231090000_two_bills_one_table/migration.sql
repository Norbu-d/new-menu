-- Phase 19: the next guests at a table get their own bill while the earlier one still waits to be paid (D-37).
-- set_aside_at: when the bill stopped being the table's current one. It stays open until it is paid.
ALTER TABLE "table_sessions" ADD COLUMN "set_aside_at" TIMESTAMPTZ(6);
-- The phone that sent the order (the random "cid" cookie), so only a phone that is new to a bill is asked whose it is.
ALTER TABLE "orders" ADD COLUMN "customer_id" UUID;

-- A table still has at most one CURRENT open bill. Bills set aside are outside that rule.
DROP INDEX "table_sessions_one_open_per_table";
CREATE UNIQUE INDEX "table_sessions_one_open_per_table"
  ON "table_sessions" ("shop_id", "table_id")
  WHERE "status" = 'open' AND NOT "is_pickup" AND "set_aside_at" IS NULL;

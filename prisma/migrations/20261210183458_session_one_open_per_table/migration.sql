-- Phase 3: a table can have at most ONE open session (D-03). A second scan or a concurrent first
-- order must join the open bill, never start another one. Prisma cannot express a partial unique
-- index, so it lives here as raw SQL.
CREATE UNIQUE INDEX "table_sessions_one_open_per_table"
  ON "table_sessions" ("shop_id", "table_id")
  WHERE "status" = 'open';

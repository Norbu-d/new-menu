-- Phase 12: a sale at the counter is a bill on one hidden table per shop (D-31).
-- The row is inactive, so its token opens no guest page and it is on no QR sheet.
ALTER TABLE "tables" ADD COLUMN "is_counter" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "tables_one_counter_per_shop" ON "tables"("shop_id") WHERE "is_counter";
ALTER TABLE "tables" ADD CONSTRAINT "tables_counter_not_scannable" CHECK (NOT ("is_counter" AND "active"));

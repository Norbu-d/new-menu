-- Phase 6: freeze what the customer owes per line (incl. GST). Revenue reports must not depend on
-- the shop's CURRENT prices_include_gst setting, which can change after the order.
ALTER TABLE "order_items" ADD COLUMN "line_total" DECIMAL(12,2);

-- Backfill existing rows with the shop's current pricing mode (only dev/demo data exists so far).
UPDATE "order_items" oi
SET "line_total" = CASE WHEN s."prices_include_gst" THEN oi."price_snapshot" * oi."qty"
                        ELSE oi."price_snapshot" * oi."qty" + oi."gst_amount" END
FROM "shops" s
WHERE s."id" = oi."shop_id";

ALTER TABLE "order_items" ALTER COLUMN "line_total" SET NOT NULL;

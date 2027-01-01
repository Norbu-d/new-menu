-- Phase 23: drinks first, food later (D-41). One cart becomes two orders on the same bill: the drinks, and the food that waits.
-- The owner's own switch, off for every shop until they turn it on.
ALTER TABLE "shops" ADD COLUMN "drinks_first" BOOLEAN NOT NULL DEFAULT false;

-- food_held_at: when the food was put on hold. food_asked_at: when the guest asked for it, or staff started it.
-- Held = still pending, food_held_at set and food_asked_at empty. The status model itself does not change (D-04).
ALTER TABLE "orders" ADD COLUMN "drinks_order_id" UUID,
  ADD COLUMN "food_held_at" TIMESTAMPTZ(6),
  ADD COLUMN "food_asked_at" TIMESTAMPTZ(6);

-- One food order per drinks order, so a repeated tap or a resent cart can never make a second one.
CREATE UNIQUE INDEX "orders_shop_id_drinks_order_id_key" ON "orders" ("shop_id", "drinks_order_id");
ALTER TABLE "orders" ADD CONSTRAINT "orders_shop_id_drinks_order_id_fkey"
  FOREIGN KEY ("shop_id", "drinks_order_id") REFERENCES "orders" ("shop_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- Phase 13: pickup orders for shops without waiters (D-33). Off for every shop until the operator turns it on.
ALTER TABLE "tables" ADD COLUMN "is_pickup" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "table_sessions" ADD COLUMN "is_pickup" BOOLEAN NOT NULL DEFAULT false;

-- One hidden counter-sale row and one hidden pickup row per shop.
DROP INDEX "tables_one_counter_per_shop";
CREATE UNIQUE INDEX "tables_one_counter_per_shop" ON "tables"("shop_id") WHERE "is_counter" AND NOT "is_pickup";
CREATE UNIQUE INDEX "tables_one_pickup_per_shop" ON "tables"("shop_id") WHERE "is_pickup";
ALTER TABLE "tables" ADD CONSTRAINT "tables_pickup_is_hidden" CHECK (NOT "is_pickup" OR "is_counter");

-- A table still has at most one open bill. Pickup bills, one per order, are outside that rule.
DROP INDEX "table_sessions_one_open_per_table";
CREATE UNIQUE INDEX "table_sessions_one_open_per_table"
  ON "table_sessions" ("shop_id", "table_id")
  WHERE "status" = 'open' AND NOT "is_pickup";

CREATE TABLE "pickup_settings" (
    "shop_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "pay_first" BOOLEAN NOT NULL DEFAULT false,
    "ring_tables" BOOLEAN NOT NULL DEFAULT false,
    "token" TEXT NOT NULL,
    "screen_token" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pickup_settings_pkey" PRIMARY KEY ("shop_id")
);
ALTER TABLE "pickup_settings" ADD CONSTRAINT "pickup_settings_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "pickup_orders" (
    "order_id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "customer_id" UUID,
    "pay_first" BOOLEAN NOT NULL,
    CONSTRAINT "pickup_orders_pkey" PRIMARY KEY ("order_id")
);
CREATE UNIQUE INDEX "pickup_orders_shop_id_order_id_key" ON "pickup_orders"("shop_id", "order_id");
CREATE INDEX "pickup_orders_shop_id_name_key_idx" ON "pickup_orders"("shop_id", "name_key");
CREATE INDEX "pickup_orders_shop_id_customer_id_idx" ON "pickup_orders"("shop_id", "customer_id");
ALTER TABLE "pickup_orders" ADD CONSTRAINT "pickup_orders_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pickup_orders" ADD CONSTRAINT "pickup_orders_shop_id_order_id_fkey" FOREIGN KEY ("shop_id", "order_id") REFERENCES "orders"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- "Come and get it": one row per order that was called, pickup or table.
CREATE TABLE "order_calls" (
    "order_id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "ready_at" TIMESTAMPTZ(6) NOT NULL,
    "calls" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "order_calls_pkey" PRIMARY KEY ("order_id")
);
CREATE UNIQUE INDEX "order_calls_shop_id_order_id_key" ON "order_calls"("shop_id", "order_id");
ALTER TABLE "order_calls" ADD CONSTRAINT "order_calls_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_calls" ADD CONSTRAINT "order_calls_shop_id_order_id_fkey" FOREIGN KEY ("shop_id", "order_id") REFERENCES "orders"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pickup_settings', 'pickup_orders', 'order_calls'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (shop_id = app_current_shop()) WITH CHECK (shop_id = app_current_shop())', t);
  END LOOP;
END
$$;
-- The app cannot turn pickup on for a shop: it may change only the owner's own choices.
GRANT SELECT ON pickup_settings TO qrmenu_app;
GRANT UPDATE (pay_first, ring_tables, token) ON pickup_settings TO qrmenu_app;
GRANT SELECT, INSERT ON pickup_orders TO qrmenu_app;
GRANT SELECT, INSERT, UPDATE ON order_calls TO qrmenu_app;

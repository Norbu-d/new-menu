-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "removed_qty" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "order_item_removals" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "order_item_id" UUID NOT NULL,
    "qty" INTEGER NOT NULL,
    "value" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "order_status" "OrderStatus" NOT NULL,
    "actor_user_id" UUID,
    "device_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_item_removals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "order_item_removals_shop_id_order_id_idx" ON "order_item_removals"("shop_id", "order_id");

-- CreateIndex
CREATE INDEX "order_item_removals_shop_id_created_at_idx" ON "order_item_removals"("shop_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "order_item_removals_shop_id_id_key" ON "order_item_removals"("shop_id", "id");

-- AddForeignKey
ALTER TABLE "order_item_removals" ADD CONSTRAINT "order_item_removals_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_item_removals" ADD CONSTRAINT "order_item_removals_shop_id_order_id_fkey" FOREIGN KEY ("shop_id", "order_id") REFERENCES "orders"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_item_removals" ADD CONSTRAINT "order_item_removals_shop_id_order_item_id_fkey" FOREIGN KEY ("shop_id", "order_item_id") REFERENCES "order_items"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_item_removals" ADD CONSTRAINT "order_item_removals_shop_id_actor_user_id_fkey" FOREIGN KEY ("shop_id", "actor_user_id") REFERENCES "users"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_item_removals" ADD CONSTRAINT "order_item_removals_shop_id_device_id_fkey" FOREIGN KEY ("shop_id", "device_id") REFERENCES "devices"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A line can lose items but never go below zero; a removal always takes at least one.
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_qty_nonneg" CHECK ("qty" >= 0 AND "removed_qty" >= 0);
ALTER TABLE "order_item_removals" ADD CONSTRAINT "order_item_removals_qty_pos" CHECK ("qty" > 0);

-- Tenant isolation, same as every shop table. Append-only for the app: never UPDATE/DELETE.
ALTER TABLE order_item_removals ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_item_removals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_item_removals
  USING (shop_id = app_current_shop()) WITH CHECK (shop_id = app_current_shop());
GRANT SELECT, INSERT ON order_item_removals TO qrmenu_app;

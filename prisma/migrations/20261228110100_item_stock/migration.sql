-- Phase 12: optional stock count. NULL = not counted, which is every item until an owner types a number.
ALTER TABLE "menu_items" ADD COLUMN "stock_count" INTEGER;
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_stock_nonneg" CHECK ("stock_count" >= 0);

-- Whether this line lowered the count, so a cancel returns only what was taken.
ALTER TABLE "order_items" ADD COLUMN "stock_taken" BOOLEAN NOT NULL DEFAULT false;

-- Every restock or correction by the owner: who, when, from what to what. Append-only for the app.
CREATE TABLE "stock_changes" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "from_count" INTEGER,
    "to_count" INTEGER,
    "actor_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_changes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "stock_changes_shop_id_id_key" ON "stock_changes"("shop_id", "id");
CREATE INDEX "stock_changes_shop_id_item_id_created_at_idx" ON "stock_changes"("shop_id", "item_id", "created_at");
ALTER TABLE "stock_changes" ADD CONSTRAINT "stock_changes_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_changes" ADD CONSTRAINT "stock_changes_shop_id_item_id_fkey" FOREIGN KEY ("shop_id", "item_id") REFERENCES "menu_items"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_changes" ADD CONSTRAINT "stock_changes_shop_id_actor_user_id_fkey" FOREIGN KEY ("shop_id", "actor_user_id") REFERENCES "users"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE stock_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stock_changes
  USING (shop_id = app_current_shop()) WITH CHECK (shop_id = app_current_shop());
GRANT SELECT, INSERT ON stock_changes TO qrmenu_app;

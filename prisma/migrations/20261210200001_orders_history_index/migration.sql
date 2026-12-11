-- Phase 6: cursor pagination of order history: ORDER BY created_at DESC, id DESC per shop.
CREATE INDEX "orders_shop_id_created_at_id_idx" ON "orders"("shop_id", "created_at", "id");

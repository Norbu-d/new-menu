-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "client_ref" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "orders_shop_id_client_ref_key" ON "orders"("shop_id", "client_ref");


-- CreateEnum
CREATE TYPE "ImageKind" AS ENUM ('logo', 'cover', 'dish');

-- AlterTable
ALTER TABLE "menu_items" ADD COLUMN     "description" TEXT,
ADD COLUMN     "photo_id" UUID;

-- CreateTable
CREATE TABLE "images" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "kind" "ImageKind" NOT NULL,
    "bytes" BYTEA NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "images_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "images_shop_id_kind_idx" ON "images"("shop_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "images_shop_id_id_key" ON "images"("shop_id", "id");

-- AddForeignKey
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_shop_id_photo_id_fkey" FOREIGN KEY ("shop_id", "photo_id") REFERENCES "images"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "images" ADD CONSTRAINT "images_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One logo and one cover per shop; any number of dish photos.
CREATE UNIQUE INDEX "images_one_logo_or_cover" ON "images"("shop_id", "kind") WHERE "kind" IN ('logo', 'cover');
-- Stored images are our own re-encoded output: never empty, never huge.
ALTER TABLE "images" ADD CONSTRAINT "images_size" CHECK (octet_length("bytes") BETWEEN 1 AND 1048576 AND "width" > 0 AND "height" > 0);
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_description_len" CHECK (char_length("description") <= 200);

-- Tenant isolation, same as every shop table. Images are replaced, not edited: no UPDATE.
ALTER TABLE images ENABLE ROW LEVEL SECURITY;
ALTER TABLE images FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON images
  USING (shop_id = app_current_shop()) WITH CHECK (shop_id = app_current_shop());
GRANT SELECT, INSERT, DELETE ON images TO qrmenu_app;

-- Phase 8: product tier per shop + where the sink tier forwards orders. Existing shops stay 'full'.
CREATE TYPE "ShopTier" AS ENUM ('menu_only', 'sink', 'full');
CREATE TYPE "SinkKind" AS ENUM ('telegram');
ALTER TABLE "shops" ADD COLUMN     "sink_kind" "SinkKind",
ADD COLUMN     "sink_target" TEXT,
ADD COLUMN     "tier" "ShopTier" NOT NULL DEFAULT 'full';

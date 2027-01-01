-- Phase 25: staff close the shop, and its QR codes stop taking orders until they open it again (D-43).
-- When it was closed, so the board can say since when. NULL = open, which every shop is after this migration.
ALTER TABLE "shops" ADD COLUMN "closed_at" TIMESTAMPTZ(6);

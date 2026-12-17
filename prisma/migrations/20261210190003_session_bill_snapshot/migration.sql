-- Phase 5: freeze the issued bill/invoice document on the session (reprints must match the original).
-- AlterTable
ALTER TABLE "table_sessions" ADD COLUMN     "bill_snapshot" JSONB;


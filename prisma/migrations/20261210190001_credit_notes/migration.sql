-- Phase 5: credit notes (full reversal of an issued bill) with their own gapless serial series.
ALTER TABLE "invoice_counters" ADD COLUMN     "next_credit_serial" INTEGER NOT NULL DEFAULT 1;


-- CreateTable
CREATE TABLE "credit_notes" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "serial" INTEGER,
    "reason" TEXT NOT NULL,
    "subtotal" DECIMAL(12,2) NOT NULL,
    "gst_total" DECIMAL(12,2) NOT NULL,
    "service_charge" DECIMAL(12,2) NOT NULL,
    "rounding" DECIMAL(12,2) NOT NULL,
    "total" DECIMAL(12,2) NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issued_by" UUID NOT NULL,

    CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "credit_notes_shop_id_issued_at_idx" ON "credit_notes"("shop_id", "issued_at");

-- CreateIndex
CREATE UNIQUE INDEX "credit_notes_shop_id_id_key" ON "credit_notes"("shop_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "credit_notes_shop_id_session_id_key" ON "credit_notes"("shop_id", "session_id");

-- CreateIndex
CREATE UNIQUE INDEX "credit_notes_shop_id_serial_key" ON "credit_notes"("shop_id", "serial");

-- AddForeignKey

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_shop_id_session_id_fkey" FOREIGN KEY ("shop_id", "session_id") REFERENCES "table_sessions"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_shop_id_issued_by_fkey" FOREIGN KEY ("shop_id", "issued_by") REFERENCES "users"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Tenant isolation, same as every shop table (Phase 2). Append-only for the app: never UPDATE/DELETE.
ALTER TABLE credit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_notes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON credit_notes
  USING (shop_id = app_current_shop()) WITH CHECK (shop_id = app_current_shop());
GRANT SELECT, INSERT ON credit_notes TO qrmenu_app;

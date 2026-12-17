-- Phase 6: daily reconciliation inputs (cash declared blind by staff, bank credited by owner).
CREATE TABLE "day_reconciliations" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "business_date" DATE NOT NULL,
    "cash_declared" DECIMAL(12,2),
    "cash_declared_by" UUID,
    "cash_declared_at" TIMESTAMPTZ(6),
    "bank_credited" DECIMAL(12,2),
    "bank_entered_by" UUID,
    "bank_entered_at" TIMESTAMPTZ(6),
    "note" TEXT,

    CONSTRAINT "day_reconciliations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "day_reconciliations_shop_id_id_key" ON "day_reconciliations"("shop_id", "id");
CREATE UNIQUE INDEX "day_reconciliations_shop_id_business_date_key" ON "day_reconciliations"("shop_id", "business_date");
ALTER TABLE "day_reconciliations" ADD CONSTRAINT "day_reconciliations_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "day_reconciliations" ADD CONSTRAINT "day_reconciliations_shop_id_cash_declared_by_fkey" FOREIGN KEY ("shop_id", "cash_declared_by") REFERENCES "users"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "day_reconciliations" ADD CONSTRAINT "day_reconciliations_shop_id_bank_entered_by_fkey" FOREIGN KEY ("shop_id", "bank_entered_by") REFERENCES "users"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE day_reconciliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE day_reconciliations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON day_reconciliations
  USING (shop_id = app_current_shop()) WITH CHECK (shop_id = app_current_shop());
GRANT SELECT, INSERT, UPDATE ON day_reconciliations TO qrmenu_app;

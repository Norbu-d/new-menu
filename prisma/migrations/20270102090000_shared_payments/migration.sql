-- Phase 21: one bill, several payments (D-39). Rows exist only for a bill that was paid in parts; a bill paid
-- in one go keeps its method on table_sessions as before. Nothing in existing tables changes.
CREATE TABLE "bill_payments" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL CHECK ("amount" > 0),
    "payment_method" "PaymentMethod" NOT NULL,
    "payment_app" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,
    "device_id" UUID,
    "removed_at" TIMESTAMPTZ(6),
    "removed_by" UUID,
    CONSTRAINT "bill_payments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "bill_payments_shop_id_session_id_idx" ON "bill_payments"("shop_id", "session_id");
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_shop_id_session_id_fkey" FOREIGN KEY ("shop_id", "session_id") REFERENCES "table_sessions"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "bill_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bill_payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "bill_payments" USING (shop_id = app_current_shop()) WITH CHECK (shop_id = app_current_shop());
-- No DELETE: a payment taken off by mistake stays on record with who did it and when.
GRANT SELECT, INSERT, UPDATE ON bill_payments TO qrmenu_app;

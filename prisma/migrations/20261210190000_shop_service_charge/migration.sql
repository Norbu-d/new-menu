-- Phase 5: per-shop service charge rate (percent of net subtotal). 0 = no service charge.
ALTER TABLE "shops" ADD COLUMN     "service_charge_rate" DECIMAL(5,2) NOT NULL DEFAULT 0;

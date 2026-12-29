-- Phase 15: where to send "your order is ready" for a guest who allowed it (D-35). One row per waiting order.
CREATE TABLE "order_pushes" (
    "order_id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "order_pushes_pkey" PRIMARY KEY ("order_id")
);
CREATE UNIQUE INDEX "order_pushes_shop_id_order_id_key" ON "order_pushes"("shop_id", "order_id");
ALTER TABLE "order_pushes" ADD CONSTRAINT "order_pushes_shop_id_order_id_fkey" FOREIGN KEY ("shop_id", "order_id") REFERENCES "orders"("shop_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "order_pushes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "order_pushes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "order_pushes" USING (shop_id = app_current_shop()) WITH CHECK (shop_id = app_current_shop());
GRANT SELECT, INSERT, UPDATE, DELETE ON order_pushes TO qrmenu_app;

-- An order can finish in several places (collected, served, paid, cancelled by staff or guest). The
-- database forgets the phone in all of them, so no new place can forget to.
CREATE FUNCTION forget_order_push() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM order_pushes WHERE shop_id = NEW.shop_id AND order_id = NEW.id;
  RETURN NULL;
END
$$;
CREATE TRIGGER orders_forget_push AFTER UPDATE OF status ON orders
  FOR EACH ROW WHEN (NEW.status IN ('served', 'cancelled')) EXECUTE FUNCTION forget_order_push();

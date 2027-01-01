-- Phase 20: orders taken on the phone (D-38). A phone order waits here and becomes a normal order only when
-- staff start it, so revenue, stock, order numbers and bills never see one that is still waiting.
ALTER TABLE "pickup_settings" ADD COLUMN "phone_orders" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "phone_orders" (
    "id" UUID NOT NULL,
    "shop_id" UUID NOT NULL,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('collect', 'eat_in')),
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "note" TEXT,
    "due_at" TIMESTAMPTZ(6) NOT NULL,
    "ring_at" TIMESTAMPTZ(6) NOT NULL,
    "items" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'waiting' CHECK ("status" IN ('waiting', 'started', 'cancelled')),
    "order_id" UUID,
    "cancel_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "device_id" UUID,
    "closed_at" TIMESTAMPTZ(6),
    "closed_by" UUID,
    CONSTRAINT "phone_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "phone_orders_started_has_order" CHECK (("status" = 'started') = ("order_id" IS NOT NULL))
);
CREATE UNIQUE INDEX "phone_orders_shop_id_order_id_key" ON "phone_orders"("shop_id", "order_id");
CREATE INDEX "phone_orders_shop_id_status_closed_at_idx" ON "phone_orders"("shop_id", "status", "closed_at");
ALTER TABLE "phone_orders" ADD CONSTRAINT "phone_orders_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "phone_orders" ADD CONSTRAINT "phone_orders_shop_id_order_id_fkey" FOREIGN KEY ("shop_id", "order_id") REFERENCES "orders"("shop_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "phone_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "phone_orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "phone_orders" USING (shop_id = app_current_shop()) WITH CHECK (shop_id = app_current_shop());
GRANT SELECT, INSERT, UPDATE ON phone_orders TO qrmenu_app;
-- Guests who eat in get a table when they arrive: the order then stops being a named one at the counter.
GRANT DELETE ON pickup_orders TO qrmenu_app;

-- ─── The operator's switch, beside pickup and the table ring (D-34) ──────────
DROP FUNCTION admin_features(uuid, text);
CREATE FUNCTION admin_features(p_sid uuid, p_hash text) RETURNS TABLE (shop_id uuid, pickup boolean, table_ring boolean, open_pickup int, phone_orders boolean, waiting_phone int)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM admin_require(p_sid, p_hash);
  RETURN QUERY SELECT s.shop_id, s.enabled, s.ring_tables,
    (SELECT count(*)::int FROM pickup_orders p JOIN orders o ON o.id = p.order_id WHERE p.shop_id = s.shop_id AND o.status IN ('pending', 'preparing')),
    s.phone_orders,
    (SELECT count(*)::int FROM phone_orders c WHERE c.shop_id = s.shop_id AND c.status = 'waiting')
    FROM pickup_settings s;
END $$;
REVOKE ALL ON FUNCTION admin_features(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_features(uuid, text) TO qrmenu_app;

-- Returns how many orders of that kind are still open. Off stops new ones only: those are finished as usual.
CREATE OR REPLACE FUNCTION admin_set_feature(p_sid uuid, p_hash text, p_shop uuid, p_feature text, p_on boolean) RETURNS int
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require_fresh(p_sid, p_hash); t "ShopTier"; was boolean; left_open int;
BEGIN
  SELECT tier INTO t FROM shops WHERE id = p_shop FOR UPDATE;
  IF NOT FOUND OR p_feature NOT IN ('pickup', 'table_ring', 'phone_orders') THEN RAISE EXCEPTION 'ADMIN_NOT_FOUND'; END IF;
  IF p_on AND t <> 'full' THEN RAISE EXCEPTION 'ADMIN_NOT_FULL'; END IF;
  IF p_on THEN
    INSERT INTO pickup_settings (shop_id, token, screen_token)
      VALUES (p_shop, translate(encode(gen_random_bytes(12), 'base64'), '+/', '-_'), translate(encode(gen_random_bytes(12), 'base64'), '+/', '-_'))
      ON CONFLICT (shop_id) DO NOTHING;
  END IF;
  IF p_feature = 'phone_orders' THEN
    SELECT count(*) INTO left_open FROM phone_orders WHERE shop_id = p_shop AND status = 'waiting';
  ELSE
    SELECT count(*) INTO left_open FROM pickup_orders p JOIN orders o ON o.id = p.order_id WHERE p.shop_id = p_shop AND o.status IN ('pending', 'preparing');
  END IF;
  SELECT CASE p_feature WHEN 'pickup' THEN enabled WHEN 'table_ring' THEN ring_tables ELSE s.phone_orders END INTO was FROM pickup_settings s WHERE shop_id = p_shop;
  IF coalesce(was, false) = p_on THEN RETURN left_open; END IF;
  UPDATE pickup_settings s SET enabled = CASE WHEN p_feature = 'pickup' THEN p_on ELSE s.enabled END,
                               ring_tables = CASE WHEN p_feature = 'table_ring' THEN p_on ELSE s.ring_tables END,
                               phone_orders = CASE WHEN p_feature = 'phone_orders' THEN p_on ELSE s.phone_orders END
   WHERE shop_id = p_shop;
  INSERT INTO operator_actions (operator_id, action, target_shop_id, detail)
    VALUES (op, CASE WHEN p_on THEN 'feature_on' ELSE 'feature_off' END, p_shop, jsonb_build_object('feature', p_feature, 'open_orders', left_open));
  RETURN left_open;
END $$;

-- Replacing the function reset where it looks for pgcrypto; see 20261229100000_admin_security.
DO $$
DECLARE s text;
BEGIN
  SELECT n.nspname INTO s FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pgcrypto';
  IF s <> 'public' THEN
    EXECUTE format('ALTER FUNCTION admin_set_feature(uuid, text, uuid, text, boolean) SET search_path = public, %I, pg_temp', s);
  END IF;
END $$;

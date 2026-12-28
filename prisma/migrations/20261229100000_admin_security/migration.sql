-- Phase 14: a stronger super admin login, and pickup and the table ring as the operator's switches (D-34).
--
-- 1. The authenticator code is now checked inside the database. Before, the app role could read the
--    code's secret and open a session itself, so one bug that let someone run SQL as the app was enough
--    to become the operator. Now it needs a real code from the phone, and gets five tries.
-- 2. Wrong codes are counted here, so a restart of the app does not give new tries.
-- 3. A change needs a code typed in the last 10 minutes, so an open or stolen session can only look.
-- 4. A new sign-in ends the one before it.
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;

ALTER TABLE "operators" ADD COLUMN "wrong_codes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "operators" ADD COLUMN "locked_until" TIMESTAMPTZ(6);
ALTER TABLE "operator_sessions" ADD COLUMN "confirmed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "operator_sessions" SET "revoked_at" = now() WHERE "revoked_at" IS NULL;

-- The step (30 s) a code belongs to, one step either side of p_step, or null. RFC 6238: SHA-1, 6 digits.
CREATE FUNCTION admin_code_step(p_secret text, p_code text, p_step bigint) RETURNS bigint
  LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE k bytea := ''; buf int := 0; bits int := 0; c text; mac bytea; o int; s bigint; hit bigint;
BEGIN
  FOREACH c IN ARRAY string_to_array(p_secret, NULL) LOOP
    buf := ((buf << 5) | (strpos('ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', c) - 1)) & 65535;
    bits := bits + 5;
    IF bits >= 8 THEN bits := bits - 8; k := k || set_byte('\x00'::bytea, 0, (buf >> bits) & 255); END IF;
  END LOOP;
  FOR s IN p_step - 1 .. p_step + 1 LOOP
    mac := hmac(int8send(s), k, 'sha1');
    o := get_byte(mac, 19) & 15;
    IF p_code = lpad(((((get_byte(mac, o) & 127) << 24) | (get_byte(mac, o + 1) << 16) | (get_byte(mac, o + 2) << 8) | get_byte(mac, o + 3)) % 1000000)::text, 6, '0')
      THEN hit := s; END IF;
  END LOOP;
  RETURN hit;
END $$;

-- Uses a code up. Never raises: a raise would undo the count. Five wrong in a row pause the login for 15 minutes.
CREATE FUNCTION admin_use_code(p_operator uuid, p_code text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE o operators%ROWTYPE; step bigint;
BEGIN
  SELECT * INTO o FROM operators WHERE id = p_operator AND active FOR UPDATE;
  IF NOT FOUND OR o.locked_until > now() THEN RETURN false; END IF;
  step := admin_code_step(o.totp_secret, p_code, floor(extract(epoch FROM clock_timestamp()) / 30)::bigint);
  IF step > o.totp_last_step THEN
    UPDATE operators SET totp_last_step = step, wrong_codes = 0, locked_until = NULL WHERE id = o.id;
    RETURN true;
  END IF;
  UPDATE operators SET wrong_codes = CASE WHEN o.wrong_codes >= 4 THEN 0 ELSE o.wrong_codes + 1 END,
                       locked_until = CASE WHEN o.wrong_codes >= 4 THEN now() + interval '15 minutes' END WHERE id = o.id;
  INSERT INTO operator_actions (operator_id, action, detail) VALUES (o.id, 'wrong_code', jsonb_build_object('paused', o.wrong_codes >= 4));
  RETURN false;
END $$;

-- The code's secret no longer leaves the database.
DROP FUNCTION admin_login_candidate(text);
CREATE FUNCTION admin_login_candidate(p_email text) RETURNS TABLE (id uuid, password_hash text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT o.id, o.password_hash FROM operators o WHERE o.active AND o.email = lower(p_email) $$;

DROP FUNCTION admin_open_session(uuid, bigint, uuid, text, int);
CREATE FUNCTION admin_open_session(p_operator uuid, p_code text, p_sid uuid, p_hash text, p_ttl_seconds int) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE ended int;
BEGIN
  IF NOT admin_use_code(p_operator, p_code) THEN RETURN false; END IF;
  UPDATE operator_sessions SET revoked_at = now()
   WHERE operator_id = p_operator AND revoked_at IS NULL AND expires_at > now() AND last_seen_at > now() - interval '30 minutes';
  GET DIAGNOSTICS ended = ROW_COUNT;
  INSERT INTO operator_sessions (id, operator_id, token_hash, expires_at)
    VALUES (p_sid, p_operator, p_hash, now() + make_interval(secs => least(p_ttl_seconds, 43200)));
  INSERT INTO operator_actions (operator_id, action, detail) VALUES (p_operator, 'sign_in', jsonb_build_object('ended_other', ended));
  RETURN true;
END $$;

-- "Type a new code to continue". When wrong codes pause the login, this session ends too.
CREATE FUNCTION admin_confirm(p_sid uuid, p_hash text, p_code text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require(p_sid, p_hash);
BEGIN
  IF admin_use_code(op, p_code) THEN
    UPDATE operator_sessions SET confirmed_at = now() WHERE id = p_sid;
    RETURN true;
  END IF;
  UPDATE operator_sessions SET revoked_at = now()
   WHERE id = p_sid AND EXISTS (SELECT 1 FROM operators WHERE id = op AND locked_until > now());
  RETURN false;
END $$;

CREATE FUNCTION admin_require_fresh(p_sid uuid, p_hash text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require(p_sid, p_hash);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM operator_sessions WHERE id = p_sid AND confirmed_at > now() - interval '10 minutes') THEN
    RAISE EXCEPTION 'ADMIN_CONFIRM_CODE';
  END IF;
  RETURN op;
END $$;

-- Every change asks for the fresh code, except unlocking a tablet (it changes no login and staff are waiting).
DO $$
DECLARE f text; src text;
BEGIN
  FOREACH f IN ARRAY ARRAY['admin_reset_owner_password', 'admin_reset_staff_pin', 'admin_set_paused', 'admin_set_tier', 'admin_create_shop'] LOOP
    src := pg_get_functiondef(f::regproc);
    IF position('admin_require(p_sid, p_hash)' IN src) = 0 THEN RAISE EXCEPTION '% has no session check to replace', f; END IF;
    src := replace(src, 'admin_require(p_sid, p_hash)', 'admin_require_fresh(p_sid, p_hash)');
    IF f = 'admin_set_tier' THEN
      -- A pickup order paid first has no open bill, but it still has to be made and handed over.
      IF position('status = ''open'') THEN' IN src) = 0 THEN RAISE EXCEPTION 'admin_set_tier has no open bill check to extend'; END IF;
      src := replace(src, 'cur = ''full'' AND EXISTS (SELECT 1 FROM table_sessions WHERE shop_id = p_shop AND status = ''open'') THEN',
        'cur = ''full'' AND (EXISTS (SELECT 1 FROM table_sessions WHERE shop_id = p_shop AND status = ''open'')
    OR EXISTS (SELECT 1 FROM orders WHERE shop_id = p_shop AND status IN (''pending'', ''preparing''))) THEN');
    END IF;
    EXECUTE src;
  END LOOP;
END $$;

-- What to tell the operator after signing in: was it them last time, and has anyone tried codes since?
CREATE FUNCTION admin_sign_in_news(p_sid uuid, p_hash text) RETURNS TABLE (previous_at timestamptz, wrong_codes int, ended_other int)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE op uuid := admin_require(p_sid, p_hash); prev timestamptz; cur operator_actions%ROWTYPE;
BEGIN
  SELECT * INTO cur FROM operator_actions WHERE operator_id = op AND action = 'sign_in' ORDER BY created_at DESC LIMIT 1;
  SELECT max(created_at) INTO prev FROM operator_actions WHERE operator_id = op AND action = 'sign_in' AND created_at < cur.created_at;
  RETURN QUERY SELECT prev,
    (SELECT count(*)::int FROM operator_actions WHERE operator_id = op AND action = 'wrong_code' AND created_at > coalesce(prev, '-infinity') AND created_at <= cur.created_at),
    coalesce((cur.detail->>'ended_other')::int, 0);
END $$;

-- ─── Pickup and the table ring ───────────────────────────────────────────────
-- The app role loses its last way to switch the ring: only the function below changes either switch.
REVOKE UPDATE (ring_tables) ON pickup_settings FROM qrmenu_app;

CREATE FUNCTION admin_features(p_sid uuid, p_hash text) RETURNS TABLE (shop_id uuid, pickup boolean, table_ring boolean, open_pickup int)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM admin_require(p_sid, p_hash);
  RETURN QUERY SELECT s.shop_id, s.enabled, s.ring_tables,
    (SELECT count(*)::int FROM pickup_orders p JOIN orders o ON o.id = p.order_id WHERE p.shop_id = s.shop_id AND o.status IN ('pending', 'preparing'))
    FROM pickup_settings s;
END $$;

-- Returns how many pickup orders are still open. Off stops new orders only: those are finished as usual.
CREATE FUNCTION admin_set_feature(p_sid uuid, p_hash text, p_shop uuid, p_feature text, p_on boolean) RETURNS int
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require_fresh(p_sid, p_hash); t "ShopTier"; was boolean; left_open int;
BEGIN
  SELECT tier INTO t FROM shops WHERE id = p_shop FOR UPDATE;
  IF NOT FOUND OR p_feature NOT IN ('pickup', 'table_ring') THEN RAISE EXCEPTION 'ADMIN_NOT_FOUND'; END IF;
  IF p_on AND t <> 'full' THEN RAISE EXCEPTION 'ADMIN_NOT_FULL'; END IF;
  IF p_on THEN
    INSERT INTO pickup_settings (shop_id, token, screen_token)
      VALUES (p_shop, translate(encode(gen_random_bytes(12), 'base64'), '+/', '-_'), translate(encode(gen_random_bytes(12), 'base64'), '+/', '-_'))
      ON CONFLICT (shop_id) DO NOTHING;
  END IF;
  SELECT count(*) INTO left_open FROM pickup_orders p JOIN orders o ON o.id = p.order_id WHERE p.shop_id = p_shop AND o.status IN ('pending', 'preparing');
  SELECT CASE p_feature WHEN 'pickup' THEN enabled ELSE ring_tables END INTO was FROM pickup_settings WHERE shop_id = p_shop;
  IF coalesce(was, false) = p_on THEN RETURN left_open; END IF;
  IF p_feature = 'pickup' THEN UPDATE pickup_settings SET enabled = p_on WHERE shop_id = p_shop;
  ELSE UPDATE pickup_settings SET ring_tables = p_on WHERE shop_id = p_shop; END IF;
  INSERT INTO operator_actions (operator_id, action, target_shop_id, detail)
    VALUES (op, CASE WHEN p_on THEN 'feature_on' ELSE 'feature_off' END, p_shop, jsonb_build_object('feature', p_feature, 'open_orders', left_open));
  RETURN left_open;
END $$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname LIKE 'admin\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF f::text !~ 'admin_(require|require_fresh|use_code|code_step)\(' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO qrmenu_app', f); END IF;
  END LOOP;
END $$;

-- pgcrypto may already be there in another schema (some hosts use "extensions"). The two functions that
-- need it then look there too. Last, a known code (RFC 6238, test time 59) is checked for real, so a problem
-- stops the update here instead of locking the operator out later.
DO $$
DECLARE s text;
BEGIN
  SELECT n.nspname INTO s FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pgcrypto';
  IF s <> 'public' THEN
    EXECUTE format('ALTER FUNCTION admin_code_step(text, text, bigint) SET search_path = public, %I, pg_temp', s);
    EXECUTE format('ALTER FUNCTION admin_set_feature(uuid, text, uuid, text, boolean) SET search_path = public, %I, pg_temp', s);
    PERFORM set_config('search_path', format('public, %I', s), true);
  END IF;
  PERFORM gen_random_bytes(12);
  IF admin_code_step('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', '287082', 1) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'The authenticator code check does not work on this database';
  END IF;
END $$;

-- Phase 11: the platform operator's own login and their few powers (D-29).
--
-- The app role qrmenu_app gets NO grant on these three tables. Everything the admin page may do is one
-- of the SECURITY DEFINER functions below, and each of them first proves a live operator session
-- (id + sha256 of its secret). So an owner or staff request, or a bug in one, cannot use them: it has
-- no operator session to show.

CREATE TABLE "operators" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "totp_secret" TEXT NOT NULL,
    -- Last authenticator time step used: a code works once.
    "totp_last_step" BIGINT NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "operators_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "operators_email_key" ON "operators"("email");

CREATE TABLE "operator_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "operator_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "operator_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "operator_sessions_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "operator_sessions_operator_id_idx" ON "operator_sessions"("operator_id");

CREATE TABLE "operator_actions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "operator_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "target_shop_id" UUID,
    -- What changed. Never a password, PIN, code or hash.
    "detail" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "operator_actions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "operator_actions_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "operator_actions_target_shop_id_fkey" FOREIGN KEY ("target_shop_id") REFERENCES "shops"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "operator_actions_created_at_idx" ON "operator_actions"("created_at");
CREATE INDEX "operator_actions_target_shop_id_created_at_idx" ON "operator_actions"("target_shop_id", "created_at");

-- Append-only for everyone, the owner role included.
CREATE FUNCTION operator_actions_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'operator_actions is append-only'; END $$;
CREATE TRIGGER operator_actions_no_change BEFORE UPDATE OR DELETE ON operator_actions
  FOR EACH ROW EXECUTE FUNCTION operator_actions_append_only();

REVOKE ALL ON operators, operator_sessions, operator_actions FROM PUBLIC;

-- ─── Login ───────────────────────────────────────────────────────────────────
CREATE FUNCTION admin_login_candidate(p_email text)
  RETURNS TABLE (id uuid, password_hash text, totp_secret text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT o.id, o.password_hash, o.totp_secret FROM operators o WHERE o.active AND o.email = lower(p_email) $$;

-- Uses up the code's time step and opens a session, in one statement each way. False = code already used.
CREATE FUNCTION admin_open_session(p_operator uuid, p_step bigint, p_sid uuid, p_hash text, p_ttl_seconds int)
  RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE operators SET totp_last_step = p_step WHERE id = p_operator AND active AND totp_last_step < p_step;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO operator_sessions (id, operator_id, token_hash, expires_at)
    VALUES (p_sid, p_operator, p_hash, now() + make_interval(secs => least(p_ttl_seconds, 43200)));
  INSERT INTO operator_actions (operator_id, action) VALUES (p_operator, 'sign_in');
  RETURN true;
END $$;

-- ─── Every other function starts with this ───────────────────────────────────
-- A session ends at expires_at, after 30 idle minutes, on sign-out, or when the operator is switched off.
CREATE FUNCTION admin_require(p_sid uuid, p_hash text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid;
BEGIN
  UPDATE operator_sessions s SET last_seen_at = now()
    FROM operators o
   WHERE s.id = p_sid AND s.token_hash = p_hash AND s.revoked_at IS NULL
     AND s.expires_at > now() AND s.last_seen_at > now() - interval '30 minutes'
     AND o.id = s.operator_id AND o.active
  RETURNING s.operator_id INTO op;
  IF op IS NULL THEN RAISE EXCEPTION 'ADMIN_SIGNED_OUT'; END IF;
  RETURN op;
END $$;

CREATE FUNCTION admin_whoami(p_sid uuid, p_hash text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require(p_sid, p_hash);
BEGIN RETURN (SELECT email FROM operators WHERE id = op); END $$;

CREATE FUNCTION admin_sign_out(p_sid uuid, p_hash text) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ UPDATE operator_sessions SET revoked_at = now() WHERE id = p_sid AND token_hash = p_hash AND revoked_at IS NULL $$;

-- ─── Reads ───────────────────────────────────────────────────────────────────
CREATE FUNCTION admin_shops(p_sid uuid, p_hash text)
  RETURNS TABLE (id uuid, name text, slug text, tier text, status text, created_at timestamptz,
                 owners jsonb, open_bills int, locked_tablets int, last_order_at timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM admin_require(p_sid, p_hash);
  RETURN QUERY
    SELECT s.id, s.name, s.slug, s.tier::text, s.status::text, s.created_at,
      coalesce((SELECT jsonb_agg(jsonb_build_object('id', u.id, 'email', u.email, 'name', u.name) ORDER BY u.created_at)
                  FROM users u WHERE u.shop_id = s.id AND u.role = 'owner' AND u.active), '[]'::jsonb),
      (SELECT count(*)::int FROM table_sessions t WHERE t.shop_id = s.id AND t.status = 'open'),
      (SELECT count(*)::int FROM devices d WHERE d.shop_id = s.id AND d.revoked_at IS NULL AND d.locked_until > now()),
      (SELECT max(o.created_at) FROM orders o WHERE o.shop_id = s.id)
    FROM shops s ORDER BY s.created_at DESC;
END $$;

CREATE FUNCTION admin_actions(p_sid uuid, p_hash text, p_limit int)
  RETURNS TABLE (at timestamptz, operator text, action text, shop text, detail jsonb)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM admin_require(p_sid, p_hash);
  RETURN QUERY
    SELECT a.created_at, o.email, a.action, s.name, a.detail
    FROM operator_actions a JOIN operators o ON o.id = a.operator_id LEFT JOIN shops s ON s.id = a.target_shop_id
    ORDER BY a.created_at DESC LIMIT least(greatest(p_limit, 1), 200);
END $$;

-- ─── Changes: each writes its own log row in the same transaction ────────────
CREATE FUNCTION admin_reset_owner_password(p_sid uuid, p_hash text, p_shop uuid, p_user uuid, p_password_hash text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require(p_sid, p_hash); who text; ended int;
BEGIN
  IF p_password_hash NOT LIKE '$argon2id$%' THEN RAISE EXCEPTION 'not an argon2id hash'; END IF;
  UPDATE users SET password_hash = p_password_hash
   WHERE id = p_user AND shop_id = p_shop AND role = 'owner' AND active RETURNING email INTO who;
  IF NOT FOUND THEN RAISE EXCEPTION 'ADMIN_NOT_FOUND'; END IF;
  UPDATE auth_sessions SET revoked_at = now() WHERE shop_id = p_shop AND user_id = p_user AND revoked_at IS NULL;
  GET DIAGNOSTICS ended = ROW_COUNT;
  INSERT INTO operator_actions (operator_id, action, target_shop_id, detail)
    VALUES (op, 'reset_owner_password', p_shop, jsonb_build_object('owner', who, 'sessions_ended', ended));
  RETURN who;
END $$;

CREATE FUNCTION admin_reset_staff_pin(p_sid uuid, p_hash text, p_shop uuid, p_pin_hash text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require(p_sid, p_hash); ended int; unlocked int;
BEGIN
  IF p_pin_hash NOT LIKE '$argon2id$%' THEN RAISE EXCEPTION 'not an argon2id hash'; END IF;
  PERFORM 1 FROM shops WHERE id = p_shop;
  IF NOT FOUND THEN RAISE EXCEPTION 'ADMIN_NOT_FOUND'; END IF;
  UPDATE users SET pin_hash = p_pin_hash, active = true WHERE shop_id = p_shop AND role = 'worker';
  IF NOT FOUND THEN
    INSERT INTO users (id, shop_id, role, pin_hash, name) VALUES (gen_random_uuid(), p_shop, 'worker', p_pin_hash, 'Counter Staff');
  END IF;
  UPDATE auth_sessions SET revoked_at = now()
   WHERE shop_id = p_shop AND revoked_at IS NULL AND user_id IN (SELECT id FROM users WHERE shop_id = p_shop AND role = 'worker');
  GET DIAGNOSTICS ended = ROW_COUNT;
  UPDATE devices SET failed_pin_attempts = 0, locked_until = NULL
   WHERE shop_id = p_shop AND (failed_pin_attempts > 0 OR locked_until IS NOT NULL);
  GET DIAGNOSTICS unlocked = ROW_COUNT;
  INSERT INTO operator_actions (operator_id, action, target_shop_id, detail)
    VALUES (op, 'reset_staff_pin', p_shop, jsonb_build_object('sessions_ended', ended, 'tablets_unlocked', unlocked));
END $$;

-- The right PIN typed wrong five times: unlock without changing it.
CREATE FUNCTION admin_unlock_tablets(p_sid uuid, p_hash text, p_shop uuid) RETURNS int
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require(p_sid, p_hash); unlocked int;
BEGIN
  PERFORM 1 FROM shops WHERE id = p_shop;
  IF NOT FOUND THEN RAISE EXCEPTION 'ADMIN_NOT_FOUND'; END IF;
  UPDATE devices SET failed_pin_attempts = 0, locked_until = NULL
   WHERE shop_id = p_shop AND revoked_at IS NULL AND locked_until > now();
  GET DIAGNOSTICS unlocked = ROW_COUNT;
  INSERT INTO operator_actions (operator_id, action, target_shop_id, detail)
    VALUES (op, 'unlock_tablets', p_shop, jsonb_build_object('tablets_unlocked', unlocked));
  RETURN unlocked;
END $$;

-- Pause remembers the status it replaced (in the log), and resume puts that back.
CREATE FUNCTION admin_set_paused(p_sid uuid, p_hash text, p_shop uuid, p_paused boolean) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require(p_sid, p_hash); cur "ShopStatus"; nxt "ShopStatus";
BEGIN
  SELECT status INTO cur FROM shops WHERE id = p_shop FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ADMIN_NOT_FOUND'; END IF;
  IF p_paused = (cur = 'suspended') THEN RETURN cur::text; END IF;
  IF p_paused THEN nxt := 'suspended';
  ELSE
    SELECT (a.detail->>'from')::"ShopStatus" INTO nxt FROM operator_actions a
     WHERE a.target_shop_id = p_shop AND a.action = 'pause' ORDER BY a.created_at DESC LIMIT 1;
    nxt := coalesce(nxt, 'active');
  END IF;
  UPDATE shops SET status = nxt WHERE id = p_shop;
  INSERT INTO operator_actions (operator_id, action, target_shop_id, detail)
    VALUES (op, CASE WHEN p_paused THEN 'pause' ELSE 'resume' END, p_shop, jsonb_build_object('from', cur, 'to', nxt));
  RETURN nxt::text;
END $$;

-- Leaving the full plan hides the board and bills, so open bills must be finished first.
CREATE FUNCTION admin_set_tier(p_sid uuid, p_hash text, p_shop uuid, p_tier text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require(p_sid, p_hash); cur "ShopTier"; nxt "ShopTier" := p_tier::"ShopTier";
BEGIN
  SELECT tier INTO cur FROM shops WHERE id = p_shop FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ADMIN_NOT_FOUND'; END IF;
  IF cur = nxt THEN RETURN; END IF;
  IF cur = 'full' AND EXISTS (SELECT 1 FROM table_sessions WHERE shop_id = p_shop AND status = 'open') THEN
    RAISE EXCEPTION 'ADMIN_OPEN_BILLS';
  END IF;
  UPDATE shops SET tier = nxt WHERE id = p_shop;
  INSERT INTO operator_actions (operator_id, action, target_shop_id, detail)
    VALUES (op, 'change_plan', p_shop, jsonb_build_object('from', cur, 'to', nxt));
END $$;

-- Only the two steps the app role cannot do: look for a clash across shops, and insert the shop row.
-- The rest (owner, PIN, tables, menu) goes in as an ordinary tenant write in the same transaction
-- (src/onboard/newShop.ts).
CREATE FUNCTION admin_create_shop(p_sid uuid, p_hash text, p_name text, p_slug text, p_email text, p_tier text,
                                  p_gst boolean, p_tin text, p_prefix text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require(p_sid, p_hash); new_id uuid := gen_random_uuid();
BEGIN
  -- Two "add" taps at once must not both pass the email check.
  PERFORM pg_advisory_xact_lock(hashtext('admin_create_shop'));
  IF EXISTS (SELECT 1 FROM shops WHERE slug = p_slug) THEN RAISE EXCEPTION 'ADMIN_SLUG_TAKEN'; END IF;
  IF EXISTS (SELECT 1 FROM users WHERE role = 'owner' AND lower(email) = lower(p_email)) THEN RAISE EXCEPTION 'ADMIN_EMAIL_TAKEN'; END IF;
  INSERT INTO shops (id, name, slug, tier, status, gst_registered, tin, prices_include_gst, invoice_prefix, business_day_cutoff)
    VALUES (new_id, p_name, p_slug, p_tier::"ShopTier", 'trial', p_gst, p_tin, true, p_prefix, 240);
  INSERT INTO operator_actions (operator_id, action, target_shop_id, detail)
    VALUES (op, 'add_restaurant', new_id, jsonb_build_object('link', p_slug, 'owner', lower(p_email), 'plan', p_tier));
  RETURN new_id;
END $$;

-- ─── Who may call them ───────────────────────────────────────────────────────
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname LIKE 'admin\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    -- admin_require is internal: the functions above call it as their owner.
    IF f::text NOT LIKE '%admin_require(%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO qrmenu_app', f); END IF;
  END LOOP;
END $$;

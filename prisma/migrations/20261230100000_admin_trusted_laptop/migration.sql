-- Phase 18: the operator's own password, and a laptop that is asked for the code once in 10 days (D-36).
-- The database stays the judge: a session without a code opens only for a laptop that gave one before.
CREATE TABLE "operator_devices" (
    "id" UUID NOT NULL,
    "operator_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "operator_devices_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "operator_devices_operator_id_idx" ON "operator_devices"("operator_id");
ALTER TABLE "operator_devices" ADD CONSTRAINT "operator_devices_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
REVOKE ALL ON operator_devices FROM PUBLIC;

-- True for a session opened without a code. Such a session cannot make a laptop trusted, so 10 days stay 10 days.
ALTER TABLE "operator_sessions" ADD COLUMN "without_code" BOOLEAN NOT NULL DEFAULT false;

-- A new password or a new phone, from the page or from the command line: every laptop needs a code again.
CREATE FUNCTION forget_operator_devices() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE operator_devices SET revoked_at = now() WHERE operator_id = NEW.id AND revoked_at IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER operators_forget_devices AFTER UPDATE OF password_hash, totp_secret, active ON operators
  FOR EACH ROW EXECUTE FUNCTION forget_operator_devices();

-- Whose trusted laptop this is, or null. Not for the app role.
CREATE FUNCTION admin_device_owner(p_dev uuid, p_dev_hash text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT d.operator_id FROM operator_devices d JOIN operators o ON o.id = d.operator_id AND o.active
       WHERE d.id = p_dev AND d.token_hash = p_dev_hash AND d.revoked_at IS NULL AND d.expires_at > now() $$;

-- For the sign-in page: show the code field or not.
CREATE FUNCTION admin_device_known(p_dev uuid, p_dev_hash text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT admin_device_owner(p_dev, p_dev_hash) IS NOT NULL $$;

-- Only straight after a sign-in with a code.
CREATE FUNCTION admin_trust_device(p_sid uuid, p_hash text, p_dev uuid, p_dev_hash text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require(p_sid, p_hash);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM operator_sessions WHERE id = p_sid AND NOT without_code AND created_at > now() - interval '1 minute') THEN RETURN false; END IF;
  INSERT INTO operator_devices (id, operator_id, token_hash, expires_at) VALUES (p_dev, op, p_dev_hash, now() + interval '10 days');
  INSERT INTO operator_actions (operator_id, action) VALUES (op, 'trust_laptop');
  RETURN true;
END $$;

-- The password is checked by the app before this, as for every sign-in. A pause after wrong codes does not
-- stop it: nobody can guess their way to a trusted laptop.
CREATE FUNCTION admin_open_trusted_session(p_operator uuid, p_dev uuid, p_dev_hash text, p_sid uuid, p_hash text, p_ttl_seconds int) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE ended int;
BEGIN
  IF admin_device_owner(p_dev, p_dev_hash) IS DISTINCT FROM p_operator OR p_operator IS NULL THEN RETURN false; END IF;
  UPDATE operator_sessions SET revoked_at = now()
   WHERE operator_id = p_operator AND revoked_at IS NULL AND expires_at > now() AND last_seen_at > now() - interval '30 minutes';
  GET DIAGNOSTICS ended = ROW_COUNT;
  INSERT INTO operator_sessions (id, operator_id, token_hash, expires_at, without_code)
    VALUES (p_sid, p_operator, p_hash, now() + make_interval(secs => least(p_ttl_seconds, 43200)), true);
  INSERT INTO operator_actions (operator_id, action, detail) VALUES (p_operator, 'sign_in', jsonb_build_object('ended_other', ended, 'trusted_laptop', true));
  RETURN true;
END $$;

-- "Is it really you?" on a trusted laptop: the app checks the password, this checks the laptop.
CREATE FUNCTION admin_confirm_trusted(p_sid uuid, p_hash text, p_dev uuid, p_dev_hash text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require(p_sid, p_hash);
BEGIN
  IF admin_device_owner(p_dev, p_dev_hash) IS DISTINCT FROM op THEN RETURN false; END IF;
  UPDATE operator_sessions SET confirmed_at = now() WHERE id = p_sid;
  RETURN true;
END $$;

CREATE FUNCTION admin_set_password(p_sid uuid, p_hash text, p_password_hash text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require_fresh(p_sid, p_hash);
BEGIN
  IF p_password_hash NOT LIKE '$argon2id$%' THEN RAISE EXCEPTION 'not a password hash'; END IF;
  UPDATE operators SET password_hash = p_password_hash WHERE id = op;
  UPDATE operator_sessions SET revoked_at = now() WHERE operator_id = op AND id <> p_sid AND revoked_at IS NULL;
  INSERT INTO operator_actions (operator_id, action) VALUES (op, 'change_password');
END $$;

CREATE FUNCTION admin_forget_devices(p_sid uuid, p_hash text) RETURNS int
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE op uuid := admin_require(p_sid, p_hash); n int;
BEGIN
  UPDATE operator_devices SET revoked_at = now() WHERE operator_id = op AND revoked_at IS NULL AND expires_at > now();
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN INSERT INTO operator_actions (operator_id, action, detail) VALUES (op, 'forget_laptops', jsonb_build_object('laptops', n)); END IF;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION forget_operator_devices(), admin_device_owner(uuid, text), admin_device_known(uuid, text), admin_trust_device(uuid, text, uuid, text),
  admin_open_trusted_session(uuid, uuid, text, uuid, text, int), admin_confirm_trusted(uuid, text, uuid, text), admin_set_password(uuid, text, text), admin_forget_devices(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_device_known(uuid, text), admin_trust_device(uuid, text, uuid, text), admin_open_trusted_session(uuid, uuid, text, uuid, text, int),
  admin_confirm_trusted(uuid, text, uuid, text), admin_set_password(uuid, text, text), admin_forget_devices(uuid, text) TO qrmenu_app;

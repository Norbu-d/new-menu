-- Phase 2: tenant isolation with Row Level Security + a dedicated non-owner app role.
--
-- The app connects as qrmenu_app (NOT the table owner, NOT BYPASSRLS), so every policy below applies.
-- Every tenant query runs inside withTenant(), which does set_config('app.shop_id', <uuid>, true)
-- in the same transaction. Outside withTenant the setting is unset/empty -> policies match nothing.
-- The migration/owner role needs BYPASSRLS (or superuser) because FORCE RLS also binds the owner.

-- ─── App role ────────────────────────────────────────────────────────────────
-- Created NOLOGIN with no password: credentials are set out of band (dev: npm run db:app-role,
-- prod: ops, Phase 7). Never put a password in a migration.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qrmenu_app') THEN
    CREATE ROLE qrmenu_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO qrmenu_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO qrmenu_app;

-- Ordinary read/write tables.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  users, devices, auth_sessions, tables, menu_items, table_sessions, orders, order_items,
  subscriptions, payments
TO qrmenu_app;

-- Append-only audit trail: no UPDATE, no DELETE, ever.
GRANT SELECT, INSERT ON order_events TO qrmenu_app;

-- Gapless serial counter: rows are created with the shop, only ever incremented (D-11).
GRANT SELECT, INSERT, UPDATE ON invoice_counters TO qrmenu_app;

-- Shops are created by the platform operator, not the app.
GRANT SELECT, UPDATE ON shops TO qrmenu_app;

-- Grants are per named table on purpose: a new table gets NO app access until a migration grants it
-- and adds its RLS policy (tests/tenancy.test.ts checks every shop_id table is covered).
-- The app never touches _prisma_migrations.

-- ─── Tenant setting helper ───────────────────────────────────────────────────
-- NULLIF: after a SET LOCAL transaction ends, the setting reads as '' (not NULL) on that pooled
-- connection; ''::uuid would raise. NULL compares false, so no rows match.
CREATE OR REPLACE FUNCTION app_current_shop() RETURNS uuid
  LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('app.shop_id', true), '')::uuid $$;

-- ─── RLS: shop-scoped tables ─────────────────────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users', 'devices', 'auth_sessions', 'tables', 'menu_items', 'table_sessions', 'orders',
    'order_items', 'order_events', 'invoice_counters', 'subscriptions', 'payments'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (shop_id = app_current_shop()) WITH CHECK (shop_id = app_current_shop())',
      t
    );
  END LOOP;
END
$$;

-- ─── RLS: shops (tenant root) ────────────────────────────────────────────────
-- Name/slug/status are public (they are in every menu URL), so the app may read any shop to resolve
-- a slug before a tenant context exists. It may only modify its own shop.
ALTER TABLE shops ENABLE ROW LEVEL SECURITY;
ALTER TABLE shops FORCE ROW LEVEL SECURITY;
CREATE POLICY shops_read ON shops FOR SELECT USING (true);
CREATE POLICY shops_update_own ON shops FOR UPDATE
  USING (id = app_current_shop()) WITH CHECK (id = app_current_shop());

-- ─── Pre-auth lookup (the one deliberate cross-tenant read) ──────────────────
-- Owner login knows only an email, not a shop. SECURITY DEFINER runs as the migration owner
-- (BYPASSRLS) and returns only what login needs. EXECUTE is granted to the app role only.
CREATE OR REPLACE FUNCTION auth_owner_candidates(p_email text)
  RETURNS TABLE (id uuid, shop_id uuid, password_hash text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.shop_id, u.password_hash
  FROM users u
  JOIN shops s ON s.id = u.shop_id
  WHERE u.role = 'owner'
    AND u.active
    AND s.status <> 'suspended'
    AND lower(u.email) = lower(p_email)
$$;

REVOKE ALL ON FUNCTION auth_owner_candidates(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_owner_candidates(text) TO qrmenu_app;
GRANT EXECUTE ON FUNCTION app_current_shop() TO qrmenu_app;

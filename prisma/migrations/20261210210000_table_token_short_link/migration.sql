-- Phase 7: short QR links. A dense QR (long URL) scans badly on a worn table sticker, so QR codes
-- encode /q/<token> instead of /m/<slug>/t/<token>. That lookup has no shop context, so:
--  1. table tokens become globally unique (random 96+ bit values; documented exception to the
--     "every unique includes shop_id" rule, like orders.public_id),
--  2. a narrow SECURITY DEFINER function maps token -> shop slug, nothing else.
CREATE UNIQUE INDEX "tables_token_key" ON "tables"("token");

CREATE OR REPLACE FUNCTION table_slug_by_token(p_token text)
  RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT s.slug FROM tables t JOIN shops s ON s.id = t.shop_id WHERE t.token = p_token AND t.active
$$;

REVOKE ALL ON FUNCTION table_slug_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION table_slug_by_token(text) TO qrmenu_app;

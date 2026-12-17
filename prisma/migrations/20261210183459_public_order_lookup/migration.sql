-- Phase 3: the customer status page GET /order/:publicId arrives with no tenant context.
-- Like auth_owner_candidates(), this is a deliberately narrow cross-tenant read: given the random
-- public_id it returns only the owning shop_id. The page then reads everything else via withTenant.
CREATE OR REPLACE FUNCTION order_shop_by_public_id(p_public_id text)
  RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT o.shop_id FROM orders o WHERE o.public_id = p_public_id
$$;

REVOKE ALL ON FUNCTION order_shop_by_public_id(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION order_shop_by_public_id(text) TO qrmenu_app;

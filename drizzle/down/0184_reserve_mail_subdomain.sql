-- Rollback of 0184_reserve_mail_subdomain: the CHECK and resolve_tenant() of 0000 and 0002, without `mail`.
-- No data to clear; never refuses.
ALTER TABLE "tenant_domain" DROP CONSTRAINT "tenant_domain_subdomain_check";
ALTER TABLE "tenant_domain" ADD CONSTRAINT "tenant_domain_subdomain_check" CHECK ("tenant_domain"."subdomain" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$' and "tenant_domain"."subdomain" not in ('www', 'app', 'admin', 'api'));
CREATE OR REPLACE FUNCTION resolve_tenant(p_subdomain text)
  RETURNS TABLE (tenant_id uuid, is_active boolean, name text, logo_url text, primary_color text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_label text := pg_catalog.lower(pg_catalog.btrim(p_subdomain, E' \t\r\n'));
  v_tenant_id uuid;
  v_caller_tenant text := pg_catalog.current_setting('app.tenant_id', true);
BEGIN
  IF v_label IS NULL
     OR v_label !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
     OR v_label IN ('www', 'app', 'admin', 'api') THEN
    RETURN;
  END IF;

  SELECT d.tenant_id INTO v_tenant_id FROM public.tenant_domain d WHERE d.subdomain = v_label;
  IF v_tenant_id IS NULL THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('app.tenant_id', v_tenant_id::text, true);
  RETURN QUERY
    SELECT t.id, t.status = 'active', t.name, t.logo_url, t.primary_color
    FROM public.tenant t
    WHERE t.id = v_tenant_id AND t.status <> 'closed';
  PERFORM pg_catalog.set_config('app.tenant_id', coalesce(v_caller_tenant, ''), true);
END
$$;

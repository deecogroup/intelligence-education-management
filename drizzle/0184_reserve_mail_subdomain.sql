-- `mail` is a reserved subdomain (follow-up to #162; ADR 0026: email is sent from mail.<domain>).
--
-- The list lives in the tenant_domain CHECK, in resolve_tenant() and in RESERVED_SUBDOMAINS
-- (src/lib/tenancy/host.ts); all three change together. The function is 0002's, only the list differs;
-- CREATE OR REPLACE keeps its owner and grants.
-- If a center already uses `mail`, the CHECK fails and nothing changes: rename that center first.
--
-- Tag 0184_reserve_mail_subdomain, journal idx 149, after 0183_owner_weekly_summary.
-- Rollback: drizzle/down/0184_reserve_mail_subdomain.sql.
ALTER TABLE "tenant_domain" DROP CONSTRAINT "tenant_domain_subdomain_check";
--> statement-breakpoint
ALTER TABLE "tenant_domain" ADD CONSTRAINT "tenant_domain_subdomain_check" CHECK ("tenant_domain"."subdomain" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$' and "tenant_domain"."subdomain" not in ('www', 'app', 'admin', 'api', 'mail'));
--> statement-breakpoint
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
     OR v_label IN ('www', 'app', 'admin', 'api', 'mail') THEN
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

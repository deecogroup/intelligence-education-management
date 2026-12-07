-- Subdomain resolution without a directory read grant (issue #4). Hand-written
-- (drizzle-kit generate --custom). Rollback: drizzle/down/0002_resolve_tenant.sql.
--
-- Before this migration the app role could SELECT tenant_domain and so list every center's
-- subdomain. Now the app has no privilege on the table at all; it calls resolve_tenant(), which
-- answers for exactly one subdomain at a time.
--
-- Behaviour (see docs/specs/architecture.md, "Subdomain resolution"):
--   * input is normalised (surrounding spaces, tabs and line breaks trimmed, lowercased) and
--     must then be a single DNS label;
--   * NULL, invalid labels, reserved names (www, app, admin, api), unknown subdomains and
--     CLOSED tenants all return zero rows, indistinguishable from each other;
--   * an ACTIVE tenant returns one row with is_active = true;
--   * a SUSPENDED tenant returns one row with is_active = false (the app shows a branded
--     "temporarily unavailable" page and must not build a request context or allow sign-in).
-- Only public login-page branding is returned (name, logo_url, primary_color): the same
-- values anyone sees on the center's login page.
--
-- RLS on `tenant` is forced and iem_owner has no BYPASSRLS, so the function reads the tenant
-- row the same way provisioning does: inside that tenant's own context. It saves the caller's
-- app.tenant_id and restores it before returning, so the context never leaks into the
-- caller's transaction; on error the (sub)transaction aborts, which also reverts the setting.
-- (A function-level `SET app.tenant_id` clause would do this automatically, but setting a
-- custom parameter there requires superuser.) Because it calls set_config the function is VOLATILE,
-- and pg_temp is listed last in search_path so temporary objects can never shadow catalog
-- or public names.

CREATE FUNCTION resolve_tenant(p_subdomain text)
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
--> statement-breakpoint
REVOKE ALL ON FUNCTION resolve_tenant(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION resolve_tenant(text) TO iem_app;
--> statement-breakpoint
-- tenant_domain stays without RLS (platform directory) but is now unreachable for the app.
REVOKE ALL ON tenant_domain FROM iem_app;

import { sql } from "drizzle-orm";
import { getDb, type Db, type Tx } from "./client";

/** What the app may know about a center before anyone signs in (drizzle/0002_resolve_tenant). */
export type ResolvedTenant = {
  tenantId: string;
  /** false = suspended: show the branded "unavailable" page; never build a request context. */
  isActive: boolean;
  /** Public login-page branding. */
  name: string;
  logoUrl: string | null;
  primaryColor: string | null;
};

type Row = {
  tenant_id: string;
  is_active: boolean;
  name: string;
  logo_url: string | null;
  primary_color: string | null;
};

/**
 * Resolve the subdomain label of `<subdomain>.<root domain>` to its center, WITHOUT tenant
 * context (this is how the context's tenantId is found). Calls the SECURITY DEFINER function
 * resolve_tenant(); the app role cannot read tenant_domain itself.
 *
 * The database trims surrounding whitespace and lowercases the input. Returns null for an unknown, invalid,
 * reserved (www, app, admin, api) or closed subdomain; callers must treat all of these the
 * same way (not found), so a visitor cannot tell them apart.
 */
export async function resolveTenantBySubdomain(
  subdomain: string,
  db: Db | Tx = getDb(),
): Promise<ResolvedTenant | null> {
  const rows = (await db.execute(
    sql`select tenant_id, is_active, name, logo_url, primary_color
        from resolve_tenant(${subdomain})`,
  )) as unknown as Row[];
  const r = rows[0];
  if (!r) return null;
  return {
    tenantId: r.tenant_id,
    isActive: r.is_active,
    name: r.name,
    logoUrl: r.logo_url,
    primaryColor: r.primary_color,
  };
}

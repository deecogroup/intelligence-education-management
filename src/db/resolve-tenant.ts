import { sql } from "drizzle-orm";
import { getDb, type Db, type Tx } from "./client";
import type { CredentialChannel } from "./schema";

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

/**
 * The ACTIVE center that connected this provider account (Zalo: the Official Account id), WITHOUT
 * tenant context (drizzle/0185, ADR 0027 §3): the webhook serves every center on one address. Call
 * it only for a request whose signature was checked. Null for an unknown account and for a center
 * that is suspended or closed; callers treat them alike. Runs its own transaction as the `system`
 * actor with no tenant; the database refuses the lookup in any other context.
 */
export async function resolveTenantByChannelAccount(
  channel: CredentialChannel,
  accountId: string,
  db: Db = getDb(),
): Promise<string | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select
        set_config('app.tenant_id', '', true),
        set_config('app.actor_type', 'system', true),
        set_config('app.user_id', '', true),
        set_config('app.role', '', true),
        set_config('app.branch_ids', '', true)`);
    const rows = (await tx.execute(
      sql`select app_tenant_for_channel_account(${channel}, ${accountId}) as id`,
    )) as unknown as { id: string | null }[];
    return rows[0]?.id ?? null;
  });
}

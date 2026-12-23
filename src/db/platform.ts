// Platform-level reads without a tenant context. PLATFORM INTERNAL: only the job scheduler
// (src/jobs/) may import this module; eslint forbids it elsewhere in src/.
import { sql } from "drizzle-orm";
import { getDb, type Db } from "./client";

/**
 * Ids of every ACTIVE center, for fan-out jobs that enqueue one job per tenant (ADR 0006 §4).
 * Calls the SECURITY DEFINER function app_active_tenant_ids() (drizzle/0008) as the `system`
 * actor with no tenant context; the database refuses the call in any other context (for
 * example inside withTenant()). Returns ids only: no names, subdomains or statuses. The app
 * role still has no access to tenant_domain.
 */
export async function listActiveTenantIds(db: Db = getDb()): Promise<string[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select
        set_config('app.tenant_id', '', true),
        set_config('app.actor_type', 'system', true),
        set_config('app.user_id', '', true),
        set_config('app.role', '', true),
        set_config('app.branch_ids', '', true)`);
    const rows = (await tx.execute(
      sql`select id from app_active_tenant_ids() as t(id)`,
    )) as unknown as { id: string }[];
    return rows.map((r) => r.id);
  });
}

/**
 * Deletes the ended windows of the per-IP counters across centers (#361, ADR 0017). Calls the
 * SECURITY DEFINER function app_signed_out_ip_cleanup() as the `system` actor with no tenant
 * context (the database refuses it in any other context). Returns how many rows went; the rows
 * hold a digest of the client IP bucket, never an address.
 */
export async function cleanSignedOutIpHits(db: Db = getDb()): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select
        set_config('app.tenant_id', '', true),
        set_config('app.actor_type', 'system', true),
        set_config('app.user_id', '', true),
        set_config('app.role', '', true),
        set_config('app.branch_ids', '', true)`);
    const rows = (await tx.execute(sql`select app_signed_out_ip_cleanup() as n`)) as unknown as { n: number }[];
    return Number(rows[0]?.n ?? 0);
  });
}

/**
 * Deletes the ended windows of the per-user heavy request counters of every center (#575, ADR 0021),
 * with app_user_request_cleanup() in the same context as cleanSignedOutIpHits().
 */
export async function cleanUserRequestHits(db: Db = getDb()): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select
        set_config('app.tenant_id', '', true),
        set_config('app.actor_type', 'system', true),
        set_config('app.user_id', '', true),
        set_config('app.role', '', true),
        set_config('app.branch_ids', '', true)`);
    const rows = (await tx.execute(sql`select app_user_request_cleanup() as n`)) as unknown as { n: number }[];
    return Number(rows[0]?.n ?? 0);
  });
}

import { eq, sql } from "drizzle-orm";
import { getDb, type Db, type Tx } from "./client";
import { contextSettings, type RequestContext, type SystemContext } from "./context";
import { branch, tenant } from "./schema";
import { isDatabaseError, supportDbError } from "./support-error";
import { SUPPORT_STATEMENT_TIMEOUT_MS, getSupportDb } from "./support-pool";

/**
 * Set the request context (app.tenant_id, app.actor_type, app.user_id, app.role,
 * app.branch_ids) on the current transaction with set_config(..., true), i.e. for this
 * transaction only. PLATFORM INTERNAL: only src/db (and DB tests that switch actors inside one
 * transaction) call this; application code uses withTenant().
 */
export async function setRequestContext(tx: Tx, ctx: RequestContext): Promise<void> {
  const s = contextSettings(ctx);
  if (ctx.actorType === "platform") {
    await tx.execute(sql`select
        set_config('app.tenant_id', ${s["app.tenant_id"]}, true),
        set_config('app.actor_type', ${s["app.actor_type"]}, true),
        set_config('app.user_id', '', true),
        set_config('app.role', '', true),
        set_config('app.branch_ids', '', true),
        set_config('app.platform_admin_id', ${s["app.platform_admin_id"]}, true),
        set_config('app.support_access_id', ${s["app.support_access_id"]}, true),
        set_config('app.support_view_id', ${s["app.support_view_id"]}, true),
        set_config('app.admin_session_hash', ${s["app.admin_session_hash"]}, true)`);
    return;
  }
  await tx.execute(sql`select
      set_config('app.tenant_id', ${s["app.tenant_id"]}, true),
      set_config('app.actor_type', ${s["app.actor_type"]}, true),
      set_config('app.user_id', ${s["app.user_id"]}, true),
      set_config('app.role', ${s["app.role"]}, true),
      set_config('app.branch_ids', ${s["app.branch_ids"]}, true)`);
}

/**
 * Run `fn` in a transaction whose request context is set with set_config(..., true), i.e. for
 * this transaction only. When the transaction ends the settings are cleared, so a pooled
 * connection never leaks context.
 *
 * This is the only supported way for application code to reach the database.
 */
export async function withTenant<T>(
  ctx: RequestContext,
  fn: (tx: Tx) => Promise<T>,
  db?: Db,
): Promise<T> {
  // Validate before opening a transaction: a malformed context never reaches the database.
  contextSettings(ctx);
  // Support staff (ADR 0027 §6): always the support login, READ ONLY, with a statement timeout.
  // A database error is rethrown without its parameters (support-error.ts); `fn`'s own errors pass.
  if (ctx.actorType === "platform") {
    try {
      return await (db ?? getSupportDb()).transaction(
        async (tx) => {
          await tx.execute(sql.raw(`set local statement_timeout = ${SUPPORT_STATEMENT_TIMEOUT_MS}`));
          await setRequestContext(tx, ctx);
          return fn(tx);
        },
        { isolationLevel: "read committed", accessMode: "read only" },
      );
    } catch (error) {
      throw isDatabaseError(error) ? supportDbError("withTenant", error) : error;
    }
  }
  return (db ?? getDb()).transaction(async (tx) => {
    await setRequestContext(tx, ctx);
    return fn(tx);
  });
}

/** A snapshot is older than the owner's "End now" and would keep reading (ADR 0027 §6). */
function refusePlatform(ctx: RequestContext): void {
  if (ctx.actorType === "platform") throw new Error("a platform support context only runs in withTenant()");
}

/**
 * withTenant() in one REPEATABLE READ, READ ONLY transaction: every query in `fn` sees the same
 * snapshot, so rows read from different tables agree (foreign keys line up), and nothing can be
 * written. For long reads that must be consistent across tables: the owner's data export (#181,
 * ADR 0018). Keep it to reads that need it; a long snapshot holds back vacuum.
 */
export async function withTenantSnapshot<T>(
  ctx: RequestContext,
  fn: (tx: Tx) => Promise<T>,
  db: Db = getDb(),
): Promise<T> {
  refusePlatform(ctx);
  contextSettings(ctx);
  return db.transaction(
    async (tx) => {
      await setRequestContext(tx, ctx);
      return fn(tx);
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * withTenantSnapshot() without READ ONLY: one REPEATABLE READ transaction that may also write.
 * For a read that must be consistent across statements and also writes its audit entry in the same
 * transaction (the cash report's Excel export, #594). Under REPEATABLE READ a write that meets a row
 * changed by a concurrent commit fails with a serialization error (40001); the audit insert only adds
 * rows, so that does not happen there. Use withTenantSnapshot() when nothing is written.
 */
export async function withTenantSnapshotWrite<T>(
  ctx: RequestContext,
  fn: (tx: Tx) => Promise<T>,
  db: Db = getDb(),
): Promise<T> {
  refusePlatform(ctx);
  contextSettings(ctx);
  return db.transaction(
    async (tx) => {
      await setRequestContext(tx, ctx);
      return fn(tx);
    },
    { isolationLevel: "repeatable read", accessMode: "read write" },
  );
}

/** The tenant of a job is not active (suspended, closed or unknown): the job must not run. */
export class TenantNotActiveError extends Error {
  constructor(readonly tenantId: string) {
    super(`tenant ${tenantId} is not active`);
    this.name = "TenantNotActiveError";
  }
}

/**
 * Run a background job's database work for one center as the `system` actor (ADR 0006 §4):
 * one transaction, the tenant must be `active` (else TenantNotActiveError), and the context
 * gets every branch of the tenant. `fn` receives the context so it can pass it on (audit).
 *
 * Jobs requested by a user (`requestedBy`) instead load that user's current role and branches
 * and use withTenant() with a `user` context, so revoked access applies to queued work.
 */
export async function withSystemActor<T>(
  tenantId: string,
  fn: (tx: Tx, ctx: SystemContext) => Promise<T>,
  db: Db = getDb(),
): Promise<T> {
  const probe: SystemContext = { actorType: "system", tenantId, userId: null, role: null, branchIds: [] };
  contextSettings(probe);
  return db.transaction(async (tx) => {
    await setRequestContext(tx, probe);
    const [t] = await tx.select({ status: tenant.status }).from(tenant).where(eq(tenant.id, tenantId));
    if (t?.status !== "active") throw new TenantNotActiveError(tenantId);
    const branches = await tx.select({ id: branch.id }).from(branch).orderBy(branch.id);
    const ctx: SystemContext = { ...probe, branchIds: branches.map((b) => b.id) };
    await setRequestContext(tx, ctx);
    return fn(tx, ctx);
  });
}

import { sql } from "drizzle-orm";
import { getDb, type Db, type Tx } from "./client";
import { contextSettings, type RequestContext } from "./context";

/**
 * Run `fn` in a transaction whose request context (app.tenant_id, app.user_id, app.role,
 * app.branch_ids) is set with set_config(..., true), i.e. for this transaction only. When the
 * transaction ends the settings are cleared, so a pooled connection never leaks context.
 *
 * This is the only supported way for application code to reach the database.
 */
export async function withTenant<T>(
  ctx: RequestContext,
  fn: (tx: Tx) => Promise<T>,
  db: Db = getDb(),
): Promise<T> {
  const settings = contextSettings(ctx);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select
      set_config('app.tenant_id', ${settings["app.tenant_id"]}, true),
      set_config('app.user_id', ${settings["app.user_id"]}, true),
      set_config('app.role', ${settings["app.role"]}, true),
      set_config('app.branch_ids', ${settings["app.branch_ids"]}, true)`);
    return fn(tx);
  });
}

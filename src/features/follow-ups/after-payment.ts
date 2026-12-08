// Payment command followed by the overdue sync (issue #118 AC5), shared by the payment Server
// Actions and tested without Next.js. The sync runs in a savepoint of the payment's transaction
// with a short lock_timeout, so a busy daily job never holds a payment back, and a failure never
// undoes the payment: the daily job does the same work. Only the error class name is logged.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import type { AuditRequest } from "@/lib/audit";
import type { Result } from "@/lib/errors";
import type { PermissionContext } from "@/lib/permissions";
import { syncOverdueAfterPayment } from "./service";

export const POST_PAYMENT_SYNC_LOCK_TIMEOUT = "2s";

export async function runThenSyncOverdue<T>(
  deps: { tx: Tx; request: AuditRequest },
  session: PermissionContext,
  command: () => Promise<Result<T>>,
  opts: { lockTimeout?: string; onSyncError?: (errorName: string) => void } = {},
): Promise<Result<T>> {
  const result = await command();
  if (!result.ok) return result;
  const lockTimeout = opts.lockTimeout ?? POST_PAYMENT_SYNC_LOCK_TIMEOUT;
  if (!/^\d+(ms|s)$/.test(lockTimeout)) throw new RangeError("invalid lock timeout");
  try {
    await deps.tx.transaction(async (sp) => {
      // SET LOCAL ends with the savepoint, success or not.
      await sp.execute(sql.raw(`set local lock_timeout = '${lockTimeout}'`));
      return syncOverdueAfterPayment({ tx: sp, request: deps.request }, session);
    });
  } catch (e) {
    // The savepoint is rolled back; the daily job does the same work.
    (opts.onSyncError ?? defaultLog)(e instanceof Error ? e.constructor.name : typeof e);
  }
  return result;
}

function defaultLog(name: string) {
  console.error(`payment: overdue sync after payment failed (${name}), the daily job will do it`);
}

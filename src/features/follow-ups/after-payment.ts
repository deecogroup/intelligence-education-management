// Payment command followed by the overdue sync of the enrolments it changed (issue #118 AC5,
// issue #257 AC1), shared by the payment Server Actions and the payment import, tested without
// Next.js. The sync runs in a savepoint of the payment's transaction with a short lock_timeout and
// touches only those enrolments (no scan, no tenant-wide lock): it waits at most for their money
// locks, which the command already holds. A failure never undoes the payment: the daily job does
// the same work. Only the error class name is logged.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import type { AuditRequest } from "@/lib/audit";
import type { Result } from "@/lib/errors";
import type { PermissionContext } from "@/lib/permissions";
import { syncOverdueAfterPayment } from "./service";

export const POST_PAYMENT_SYNC_LOCK_TIMEOUT = "2s";

type SyncOptions = { lockTimeout?: string; onSyncError?: (errorName: string) => void };

/**
 * Runs the per-enrolment overdue sync for `enrolmentIds` in a savepoint; never throws (a failure
 * is reported through onSyncError and left to the daily job). Returns the number of tasks changed
 * (0 on failure).
 */
export async function syncOverdueSafely(
  deps: { tx: Tx; request?: AuditRequest },
  session: PermissionContext,
  enrolmentIds: readonly string[],
  opts: SyncOptions = {},
): Promise<number> {
  if (enrolmentIds.length === 0) return 0;
  const lockTimeout = opts.lockTimeout ?? POST_PAYMENT_SYNC_LOCK_TIMEOUT;
  if (!/^\d+(ms|s)$/.test(lockTimeout)) throw new RangeError("invalid lock timeout");
  try {
    return await deps.tx.transaction(async (sp) => {
      // SET LOCAL ends with the savepoint, success or not.
      await sp.execute(sql.raw(`set local lock_timeout = '${lockTimeout}'`));
      return syncOverdueAfterPayment({ tx: sp, request: deps.request }, session, enrolmentIds);
    });
  } catch (e) {
    // The savepoint is rolled back; the daily job does the same work.
    (opts.onSyncError ?? defaultLog)(e instanceof Error ? e.constructor.name : typeof e);
    return 0;
  }
}

/**
 * Runs `command`; when it succeeds, syncs the overdue tasks of the enrolments `enrolmentIds`
 * names for its result (the payment's enrolment; both enrolments of a transfer).
 */
export async function runThenSyncOverdue<T>(
  deps: { tx: Tx; request: AuditRequest },
  session: PermissionContext,
  command: () => Promise<Result<T>>,
  enrolmentIds: (value: T) => readonly string[],
  opts: SyncOptions = {},
): Promise<Result<T>> {
  const result = await command();
  if (!result.ok) return result;
  await syncOverdueSafely(deps, session, enrolmentIds(result.data), opts);
  return result;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * The `enrolmentId` of a command's input, lower-cased, when it is a UUID, else none. Used once the
 * command has succeeded (so it accepted, and authorized, that enrolment).
 */
export function inputEnrolment(input: unknown): string[] {
  const v = typeof input === "object" && input !== null ? (input as { enrolmentId?: unknown }).enrolmentId : undefined;
  return typeof v === "string" && UUID.test(v) ? [v.toLowerCase()] : [];
}

function defaultLog(name: string) {
  console.error(`payment: overdue sync after payment failed (${name}), the daily job will do it`);
}

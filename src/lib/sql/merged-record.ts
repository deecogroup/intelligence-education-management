// The database refuses a row that names a merged student or parent (trigger app_refuse_merged_record,
// migration 0159, issue #493): SQLSTATE 23514 with constraint `student_merged_target` or
// `guardian_merged_target`. This is the one place that recognises the refusal and turns it into the
// Vietnamese answer (`errors.record_merge.record_merged`, issue #529). It is applied once for every
// staff Server Action and Route Handler (src/lib/permissions/entry.ts), and by the services whose own
// error maps would otherwise read the same 23514 as another reason (class roster, make-up places).
// Never says which record was kept: the user opens the record again from the list.
import { fail, type AppError } from "@/lib/errors";

const MERGED_TARGET_CONSTRAINTS = new Set(["student_merged_target", "guardian_merged_target"]);
// The trigger's message, for a driver that drops the constraint name (the text is not shown to users).
const MERGED_TARGET_MESSAGE = /was merged into another record; use that record/;
const MAX_DEPTH = 6;

type PgLike = { code?: unknown; constraint_name?: unknown; constraint?: unknown; message?: unknown; cause?: unknown };

/** True when `err`, or any error it wraps (`cause` chain, e.g. a driver error inside an ORM error), is the refusal. */
export function isMergedRecordRefusal(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < MAX_DEPTH && cur && typeof cur === "object"; depth++) {
    const e = cur as PgLike;
    if (e.code === "23514") {
      const constraint = e.constraint_name ?? e.constraint;
      if (typeof constraint === "string" && MERGED_TARGET_CONSTRAINTS.has(constraint)) return true;
      if (typeof e.message === "string" && MERGED_TARGET_MESSAGE.test(e.message)) return true;
    }
    cur = e.cause;
  }
  return false;
}

/** The refusal as the 0007 Result error, or null when `err` is something else (the caller rethrows). */
export function mergedRecordFailure(err: unknown): { ok: false; error: AppError } | null {
  return isMergedRecordRefusal(err) ? fail("record_merge.record_merged") : null;
}

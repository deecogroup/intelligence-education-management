// Overdue follow-up tasks (issue #118, slice A; architecture.md §4 "Migrated: refunds, transfers,
// pauses and follow-up tasks"). Rules:
// - Who (roles.md "Tuition & payments", permission map `tuition`): the owner, branch managers and
//   accountants see and update every task of their branches; sales only tasks assigned to them
//   (the follow_up_task policies); HR and teachers are refused (403, audited) before anything is
//   looked up. A task of another branch or center is `not_found`.
// - AC4: a contact outcome is saved with its date (outcome_at, stamped by the database); marking
//   a task done never clears overdue, only payment does. A done or closed task is final.
// - Sales may record the outcome and mark their own task done, nothing else (the guard trigger
//   says so again); reassigning is for the owner, branch managers and accountants, to a user the
//   database accepts (app_follow_up_assignable: active, a tuition role, works at the branch).
// - Tasks are never opened by staff: the daily job (src/jobs/overdue-sync.ts) opens and closes
//   overdue tasks (AC2), and the per-enrolment sync right after a payment command closes (or, after
//   a void, opens) the task of that enrolment only (AC5, #257).
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { followUpTask, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, can, type PermissionContext } from "@/lib/permissions/map";
import { FOLLOW_UP_OUTCOME_MAX, syncOverdueFollowUpsFor } from "@/modules/records";
import { auditSyncedTasks } from "@/modules/records/overdue-sync";

export type FollowUpDeps = { tx: Tx; request?: AuditRequest };

// A refusal is audited against the enrolment the task is about (the audit entity types have no task).
const entity = (id?: string) => ({ entity: { type: "enrolment" as const, id } });

/** Trimmed, NFC, line breaks kept as single spaces; empty text means "no outcome entered". */
const outcomeText = z
  .string()
  .transform((s) => s.normalize("NFC").replace(/\s+/g, " ").trim())
  .pipe(z.string().max(FOLLOW_UP_OUTCOME_MAX));

export const updateFollowUpTaskSchema = z.strictObject({
  id: z.uuid(),
  version: z.coerce.number().int().min(1),
  /** The contact outcome (what the family said or promised). Absent = leave as is. */
  outcome: outcomeText.optional(),
  /** Mark the task done (final). Does not clear overdue (AC4). */
  markDone: z.boolean().optional(),
  /** Reassign (managers only); null = unassign. Absent = leave as is. */
  assignedUserId: z.uuid().nullable().optional(),
});
export type UpdateFollowUpTaskInput = z.input<typeof updateFollowUpTaskSchema>;

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const MANAGER_ROLES = new Set(["owner", "branch_manager", "accountant"]);

/**
 * Records a contact outcome, marks done and/or reassigns one task, with optimistic `version`.
 * Writes `follow_up_task.updated` in the same transaction.
 */
export async function updateTask(deps: FollowUpDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string; status: "open" | "done" | "closed" }>> {
  // HR and teachers are refused before anything is looked up.
  authorize(ctx, "write", "tuition", null, entity());
  const parsed = updateFollowUpTaskSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const input = parsed.data;
  const { tx } = deps;
  const id = input.id.toLowerCase();

  const [current] = await tx.select().from(followUpTask).where(and(eq(followUpTask.tenantId, ctx.tenantId), eq(followUpTask.id, id)));
  if (!current) return fail("not_found");
  authorize(ctx, "write", "tuition", current.branchId, entity(current.enrolmentId));
  if (current.version !== input.version) return fail("conflict.stale");
  if (current.status !== "open") return fail("follow_up.final");

  const reassign = input.assignedUserId !== undefined && input.assignedUserId !== current.assignedUserId;
  if (reassign && !MANAGER_ROLES.has(ctx.role)) return fail("follow_up.assign_not_allowed");
  const outcomeGiven = input.outcome !== undefined && input.outcome !== "";
  if (input.outcome === "" && !input.markDone && !reassign) return fail("follow_up.outcome_required", { fields: { outcome: "follow_up.outcome_required" } });
  const outcomeChanged = outcomeGiven && input.outcome !== current.outcome;
  if (!outcomeChanged && !input.markDone && !reassign) return fail("follow_up.nothing_to_change");

  const set = {
    version: sql`${followUpTask.version} + 1`,
    ...(outcomeChanged ? { outcome: input.outcome } : {}),
    ...(input.markDone ? { status: "done" as const } : {}),
    ...(reassign ? { assignedUserId: input.assignedUserId ?? null } : {}),
  };

  let updated: { status: "open" | "done" | "closed"; assignedUserId: string | null; dueOn: string; enrolmentId: string; branchId: string }[];
  try {
    // A savepoint, so a refused write leaves the request's transaction usable.
    updated = await tx.transaction((sp) =>
      sp
        .update(followUpTask)
        .set(set)
        .where(and(eq(followUpTask.tenantId, ctx.tenantId), eq(followUpTask.id, id), eq(followUpTask.version, input.version)))
        .returning({
          status: followUpTask.status,
          assignedUserId: followUpTask.assignedUserId,
          dueOn: followUpTask.dueOn,
          enrolmentId: followUpTask.enrolmentId,
          branchId: followUpTask.branchId,
        }),
    );
  } catch (e) {
    const c = pgError(e);
    switch (c.constraint_name) {
      case "follow_up_task_final":
        return fail("follow_up.final");
      case "follow_up_task_not_yet_overdue":
        return fail("follow_up.not_yet_overdue");
      case "follow_up_task_assignee":
        return fail("follow_up.assignee_invalid", { fields: { assignedUserId: "follow_up.assignee_invalid" } });
      case "follow_up_task_sales":
        return fail("follow_up.assign_not_allowed");
      case "follow_up_task_outcome_check":
        return fail("validation.too_long", { fields: { outcome: "validation.too_long" } });
      default:
        throw e;
    }
  }
  const row = updated[0];
  // 0 rows: someone saved first (the version moved), or row security refused the write.
  if (!row) return fail("conflict.stale");
  await writeAudit(tx, {
    action: "follow_up_task.updated",
    entityType: "follow_up_task",
    entityId: id,
    branchId: row.branchId,
    metadata: {
      enrolmentId: row.enrolmentId,
      status: row.status,
      assignedUserId: row.assignedUserId,
      dueOn: row.dueOn,
      outcomeRecorded: outcomeChanged,
    },
    request: deps.request,
  });
  return ok({ id, status: row.status });
}

/** Whether the user may run the sync for their branches (owner, branch manager, accountant). */
export const canSyncOverdue = (ctx: PermissionContext): boolean => MANAGER_ROLES.has(ctx.role) && can(ctx, "write", "tuition");

/** Roles whose payments run the per-enrolment overdue sync (every tuition writer, sales included). */
const TUITION_WRITER_ROLES = new Set(["owner", "branch_manager", "accountant", "sales"]);

/**
 * Runs the overdue sync for the enrolments a payment command just changed (#257 AC1; #118 AC5),
 * as the signed-in user: an open overdue task closes at once when the payment clears the overdue
 * amount, and a task opens again when a void makes the enrolment overdue. Only those enrolments:
 * no scan, no tenant-wide lock. Any tuition writer (owner, branch manager, accountant, sales);
 * enrolments outside the user's branches are ignored by the database. Audits each task changed
 * (`follow_up_task.created` / `.closed`). Returns the number of tasks changed.
 */
export async function syncOverdueAfterPayment(deps: FollowUpDeps, ctx: PermissionContext, enrolmentIds: readonly string[]): Promise<number> {
  if (enrolmentIds.length === 0 || !TUITION_WRITER_ROLES.has(ctx.role) || !can(ctx, "write", "tuition")) return 0;
  const changes = await syncOverdueFollowUpsFor(deps.tx, enrolmentIds);
  await auditSyncedTasks(deps.tx, changes, { request: deps.request });
  return changes.length;
}

// Lead pipeline (issue #108, slice D). Contract: architecture.md §4 "Migrated: lead pipeline". Rules:
// - Owner, branch managers and sales add and move leads of their branches; the accountant reads
//   only; HR and teachers: 403 (permission map `leads`; the database checks it again with
//   app_can_write_student_records(), migrations 0018 and 0051).
// - A lead of another branch or tenant is `not_found` (row security hides it).
// - A new lead is a student in status `lead` with one parent (a parent phone that already belongs
//   to a parent links the lead as a sibling, defaults row 38) and a `lead` row in the first
//   stage. A student with the same parent phone and a same or similar name is a likely or possible
//   duplicate (defaults row 16): staff confirm. Stages move only through app_lead_move(), which
//   writes the history row; `enrolled` is reached by an enrolment (markLeadEnrolled, AC4).
// - Audit entries carry stages, reason codes and ids only, never names, phones or note text.
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  appUser,
  branch,
  enrolment,
  guardian,
  lead,
  leadSource,
  leadStageEvent,
  student,
  studentGuardian,
  type Tx,
} from "@/db";
import {
  LEAD_STAGES,
  type LeadLostReason,
  type LeadSourceKey,
  type LeadStage,
} from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import {
  authorize,
  can,
  ForbiddenError,
  type PermissionContext,
} from "@/lib/permissions/map";
import { getTenantSetting } from "@/lib/settings/read";
import { compareNames, normalizeName } from "@/features/import/check";
import {
  insertStudentWithParent,
  isUnique,
  matchPhone,
  type StudentDeps,
} from "@/features/students/service";
import { tenantToday } from "@/lib/tenancy/today";
import {
  addDaysIso,
  assignLeadSchema,
  createLeadSchema,
  fieldErrors,
  moveLeadSchema,
} from "./form";
import {
  LEAD_BOARD_CLOSED_DAYS,
  LEAD_BOARD_COLUMN_CAP,
  LEAD_FOLLOW_UP_MAX_DAYS,
  LEAD_LIST_PAGE_SIZE,
  type FollowUpFilter,
  type LeadBoard,
  type LeadAssignment,
  type LeadFormOptions,
  type LeadHistoryEvent,
  type LeadList,
  type LeadRow,
} from "./types";

export type LeadDeps = StudentDeps;

const invalid = (fields: Record<string, string>) =>
  fail("validation.invalid", { fields: fields as Record<string, ErrorCode> });

/** The Postgres error behind a driver error (drizzle wraps it in `cause`). */
function pgError(e: unknown): { code?: string; constraint?: string } {
  const err = e as {
    code?: string;
    constraint_name?: string;
    cause?: { code?: string; constraint_name?: string };
  };
  const c = err.cause ?? err;
  return { code: c.code, constraint: c.constraint_name };
}

// ----- settings: which stages a center uses -----------------------------------------------------

/** Stages the center uses (defaults row 6): the placement test and the trial stages are settings. */
export async function enabledStages(tx: Tx): Promise<LeadStage[]> {
  const [placement, trial] = await Promise.all([
    getTenantSetting(tx, "leads.placement_test_stage"),
    getTenantSetting(tx, "leads.trial_stages"),
  ]);
  return LEAD_STAGES.filter((s) =>
    s === "placement_test"
      ? placement
      : s === "trial" || s === "trial_done"
        ? trial
        : true,
  );
}

/** The follow-up date must be from today to a year ahead (tenant zone). */
function followUpError(
  date: string,
  today: string,
): "leads.follow_up_in_past" | "leads.follow_up_too_far" | null {
  if (date < today) return "leads.follow_up_in_past";
  if (date > addDaysIso(today, LEAD_FOLLOW_UP_MAX_DAYS))
    return "leads.follow_up_too_far";
  return null;
}

// ----- createLead (AC1) -------------------------------------------------------------------------

/** AC1: adds a lead: a student in status `lead`, its parent, and the `lead` row in the first stage. */
export async function createLead(
  deps: LeadDeps,
  ctx: PermissionContext,
  raw: unknown,
): Promise<
  Result<{
    studentId: string;
    assignedUserId: string | null;
    autoAssignEmpty: boolean;
  }>
> {
  authorize(ctx, "write", "leads", null, { entity: { type: "student" } });
  const parsed = createLeadSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  authorize(ctx, "write", "leads", input.branchId, {
    entity: { type: "branch", id: input.branchId },
  });
  const { tx } = deps;
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (input.nextFollowUpDate) {
    const code = followUpError(input.nextFollowUpDate, today);
    if (code) return invalid({ nextFollowUpDate: code });
  }
  // The source must exist (row security: this center's) and be active.
  const [source] = await tx
    .select({ id: leadSource.id, status: leadSource.status })
    .from(leadSource)
    .where(eq(leadSource.id, input.leadSourceId));
  if (!source) return invalid({ leadSourceId: "validation.invalid" });
  if (source.status !== "active")
    return invalid({ leadSourceId: "leads.source_retired" });

  // Who follows the lead up (#109, defaults rows 7 and 151). Every check runs before the student
  // is inserted: a Result failure after the inserts would not roll them back.
  const mode = await getTenantSetting(tx, "leads.assignment_mode");
  let choice: "auto" | "none" | { userId: string; kind: "self" | "chosen" };
  if (ctx.role === "sales") {
    const wanted = input.assignee ?? ctx.userId;
    if (wanted === "auto") {
      if (mode !== "round_robin") return fail("leads.auto_assign_off");
      choice = "auto";
    } else if (wanted === ctx.userId) {
      choice = { userId: ctx.userId, kind: "self" };
    } else {
      // Sales name only themselves: refuses (403, audited) with reason `own`.
      authorize(ctx, "write", "lead_assignment", input.branchId, {
        entity: { type: "branch", id: input.branchId },
        subjectUserId: wanted,
      });
      return fail("auth.forbidden");
    }
  } else if (input.assignee === undefined) {
    choice = mode === "round_robin" ? "auto" : "none";
  } else if (input.assignee === "auto") {
    if (mode !== "round_robin") return fail("leads.auto_assign_off");
    authorize(ctx, "write", "lead_assignment", input.branchId, {
      entity: { type: "branch", id: input.branchId },
    });
    choice = "auto";
  } else {
    authorize(ctx, "write", "lead_assignment", input.branchId, {
      entity: { type: "branch", id: input.branchId },
      subjectUserId: input.assignee,
    });
    if (!(await assigneeOk(tx, input.assignee, input.branchId)))
      return invalid({ assignee: "leads.assignee_not_eligible" });
    choice = { userId: input.assignee, kind: "chosen" };
  }

  // Defaults row 16: same phone and same name = likely duplicate, a similar name = possible;
  // at any branch. Different names with the same phone are siblings (no warning).
  const matches = await matchPhone(tx, input.guardian.phone);
  const name = normalizeName(input.studentFullName);
  let duplicate: (typeof matches)[number] | undefined;
  let level: "same" | "similar" | null = null;
  for (const m of matches) {
    if (!m.studentFullName) continue;
    const c = compareNames(name, normalizeName(m.studentFullName));
    if (c === "same") {
      duplicate = m;
      level = "same";
      break;
    }
    if (c === "similar" && level === null) {
      duplicate = m;
      level = "similar";
    }
  }
  if (duplicate && !input.overrideDuplicate) {
    const visible =
      duplicate.studentBranchId !== null &&
      ctx.branchIds.includes(duplicate.studentBranchId);
    return fail("leads.possible_duplicate", {
      meta: {
        match: level === "same" ? "likely" : "possible",
        studentCode: duplicate.studentCode ?? "",
        branchId: duplicate.studentBranchId ?? "",
        ...(visible && duplicate.studentId
          ? { studentId: duplicate.studentId }
          : {}),
      },
    });
  }

  const created = await insertStudentWithParent(
    deps,
    ctx,
    {
      branchId: input.branchId,
      fullName: input.studentFullName,
      learningGoal: input.learningGoal,
      guardian: input.guardian,
    },
    {
      duplicateLevel: duplicate ? level : null,
      existingGuardianId: matches[0]?.guardianId ?? null,
    },
  );
  if (!created.ok) return created;
  const studentId = created.data.id;
  const insertedUserId = typeof choice === "object" ? choice.userId : null;
  try {
    await tx.insert(lead).values({
      tenantId: ctx.tenantId,
      studentId,
      branchId: input.branchId,
      assignedUserId: insertedUserId,
      leadSourceId: input.leadSourceId,
      nextFollowUpDate: input.nextFollowUpDate,
      note: input.note,
    });
  } catch (e) {
    // The error aborts the transaction: return at once; nothing of this request is kept.
    const { code, constraint } = pgError(e);
    if (code === "23514" && constraint === "lead_source_retired")
      return invalid({ leadSourceId: "leads.source_retired" });
    if (code === "23514" && constraint === "lead_assignee")
      return invalid({ assignee: "leads.assignee_not_eligible" });
    if (isUnique(e, "lead_pkey")) return fail("conflict.stale");
    throw e;
  }
  // The round-robin is the last data write: it holds the branch's pointer lock until commit, so
  // two parallel creations at one branch get different users. NULL = no active sales user there.
  let assignedUserId = insertedUserId;
  if (choice === "auto") {
    const [r] = (await tx.execute(
      sql`select app_lead_assign_round_robin(${studentId}::uuid) as id`,
    )) as unknown as { id: string | null }[];
    assignedUserId = r.id;
  }
  await writeAudit(tx, {
    action: "lead.created",
    entityType: "student",
    entityId: studentId,
    branchId: input.branchId,
    metadata: {
      stage: "enquiry",
      sourceId: input.leadSourceId,
      assignedUserId,
      followUpSet: input.nextFollowUpDate !== null,
      memoSet: input.note !== null,
      assignment:
        typeof choice === "object"
          ? choice.kind
          : assignedUserId
            ? "round_robin"
            : "none",
    },
    request: deps.request,
  });
  return ok({
    studentId,
    assignedUserId,
    autoAssignEmpty: choice === "auto" && assignedUserId === null,
  });
}

// ----- moveLead (AC2, AC3) ----------------------------------------------------------------------

type LeadState = { stage: LeadStage; branchId: string; version: number };

async function readLead(
  tx: Tx,
  studentId: string,
  lock = false,
): Promise<LeadState | null> {
  const q = tx
    .select({
      stage: lead.stage,
      branchId: lead.branchId,
      version: lead.version,
    })
    .from(lead)
    .where(eq(lead.studentId, studentId));
  const [row] = await (lock ? q.for("update") : q);
  return row ?? null;
}

/** AC3: moves a lead to another stage; a history row is written, `lost` needs a reason. */
export async function moveLead(
  deps: LeadDeps,
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<{ eventId: string; version: number }>> {
  authorize(ctx, "write", "leads", null, { entity: { type: "student" } });
  const parsed = moveLeadSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const { tx } = deps;
  // Lock the lead first (order: student, lead; the student is never locked here), so the version
  // and the active-enrolment checks below see what a concurrent move or enrolment committed.
  const current = await readLead(tx, input.studentId, true);
  if (!current) return fail("not_found");
  authorize(ctx, "write", "leads", current.branchId, {
    entity: { type: "student", id: input.studentId },
  });
  if (current.version !== input.version) return fail("conflict.stale");
  if (input.toStage === "enrolled") return fail("leads.enrolled_automatic");
  // Moving out of a stage the center no longer uses is allowed; moving into one is not.
  if (!(await enabledStages(tx)).includes(input.toStage))
    return fail("leads.stage_not_used");
  if (input.toStage === current.stage) return fail("leads.stage_unchanged");
  if (input.toStage === "lost" && input.lostReason === null)
    return invalid({ lostReason: "leads.lost_reason_required" });
  if (input.toStage !== "lost" && input.lostReason !== null)
    return invalid({ lostReason: "validation.invalid" });
  if (input.nextFollowUpDate) {
    const { today } = await tenantToday(deps, ctx.tenantId);
    const code = followUpError(input.nextFollowUpDate, today);
    if (code) return invalid({ nextFollowUpDate: code });
  }
  if (current.stage === "enrolled") {
    const [active] = await tx
      .select({ id: enrolment.id })
      .from(enrolment)
      .where(
        and(
          eq(enrolment.studentId, input.studentId),
          eq(enrolment.status, "active"),
        ),
      )
      .limit(1);
    if (active) return fail("leads.has_active_enrolment");
  }
  let eventId: string;
  try {
    const [r] = (await tx.execute(
      sql`select app_lead_move(${input.studentId}::uuid, ${input.toStage}::text, ${input.lostReason}::text, ${input.note}::text) as id`,
    )) as unknown as { id: string }[];
    eventId = r.id;
  } catch (e) {
    // The error aborts the transaction: return at once.
    const { code, constraint } = pgError(e);
    if (code === "P0002") return fail("not_found");
    if (code === "42501") return fail("auth.forbidden");
    if (code === "23514" && constraint === "lead_lost_reason_check")
      return invalid({ lostReason: "leads.lost_reason_required" });
    if (code === "23514" && constraint === "lead_stage_unchanged")
      return fail("leads.stage_unchanged");
    if (code === "23514" && constraint === "lead_enrolled_needs_enrolment")
      return fail("internal");
    throw e;
  }
  if (input.nextFollowUpDate !== undefined) {
    await tx
      .update(lead)
      .set({ nextFollowUpDate: input.nextFollowUpDate })
      .where(eq(lead.studentId, input.studentId));
  }
  const after = await readLead(tx, input.studentId);
  await writeAudit(tx, {
    action: "lead.moved",
    entityType: "student",
    entityId: input.studentId,
    branchId: current.branchId,
    metadata: {
      eventId,
      fromStage: current.stage,
      toStage: input.toStage,
      lostReason: input.lostReason,
      automatic: false,
      memoSet: input.note !== null,
      followUpChanged: input.nextFollowUpDate !== undefined,
    },
    request: deps.request,
  });
  return ok({ eventId, version: after?.version ?? current.version + 1 });
}

/** Owner and branch managers reassign leads; sales only take an unassigned one (#109 AC6); others nothing. */
export function leadAssignKind(ctx: PermissionContext): "manage" | "take" | null {
  if (ctx.role === "sales") return can(ctx, "write", "leads") ? "take" : null;
  return can(ctx, "write", "lead_assignment") ? "manage" : null;
}

// ----- assignLead (#109) -------------------------------------------------------------------------

/** `app_lead_assignee_ok`: an active sales user or branch manager of the branch, or the owner. */
async function assigneeOk(
  tx: Tx,
  userId: string,
  branchId: string,
): Promise<boolean> {
  const [r] = (await tx.execute(
    sql`select app_lead_assignee_ok(${userId}::uuid, ${branchId}::uuid) as ok`,
  )) as unknown as { ok: boolean }[];
  return r.ok;
}

/**
 * #109 AC1-AC3, AC5, AC6: gives a lead to a salesperson, takes it away, or shares it out in turn.
 * Owner and branch manager: anyone eligible at the lead's branch, null (unassign) or "auto".
 * Sales: only themselves, only while nobody has the lead ("take"). The history row (kind
 * `assignment`, from and to) is written by the database function.
 */
export async function assignLead(
  deps: LeadDeps,
  ctx: PermissionContext,
  raw: unknown,
): Promise<
  Result<{
    eventId: string | null;
    version: number;
    assignedUserId: string | null;
    /** True when "auto" landed on the current salesperson: nothing changed, nothing was written. */
    unchanged: boolean;
  }>
> {
  authorize(ctx, "write", "leads", null, { entity: { type: "student" } });
  const parsed = assignLeadSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const { tx } = deps;
  const [current] = await tx
    .select({
      branchId: lead.branchId,
      version: lead.version,
      assignedUserId: lead.assignedUserId,
    })
    .from(lead)
    .where(eq(lead.studentId, input.studentId))
    .for("update");
  if (!current) return fail("not_found");
  if (current.version !== input.version) return fail("conflict.stale");
  const entity = { type: "student", id: input.studentId } as const;
  authorize(ctx, "write", "lead_assignment", current.branchId, {
    entity,
    subjectUserId: input.userId === "auto" ? undefined : input.userId,
  });
  if (
    ctx.role === "sales" &&
    (current.assignedUserId !== null || input.userId !== ctx.userId)
  ) {
    // Sales take only an unassigned lead, for themselves (AC6, defaults row 155).
    throw new ForbiddenError({
      ctx,
      action: "write",
      resource: "lead_assignment",
      reason: "own",
      entity,
      branchId: current.branchId,
    });
  }
  if (input.userId === "auto") {
    // The round-robin function takes no note: refuse one rather than drop it silently.
    if (input.note !== null) return invalid({ note: "validation.invalid" });
    if ((await getTenantSetting(tx, "leads.assignment_mode")) !== "round_robin")
      return fail("leads.auto_assign_off");
  } else if (
    input.userId !== null &&
    ctx.role !== "sales" &&
    !(await assigneeOk(tx, input.userId, current.branchId))
  ) {
    return invalid({ userId: "leads.assignee_not_eligible" });
  }

  let eventId: string | null;
  let toUserId: string | null;
  try {
    if (input.userId === "auto") {
      const [r] = (await tx.execute(
        sql`select app_lead_assign_round_robin(${input.studentId}::uuid) as id`,
      )) as unknown as { id: string | null }[];
      if (r.id === null) return fail("leads.no_active_sales");
      toUserId = r.id;
      // No history row when the turn fell on the user who already had the lead.
      if (toUserId === current.assignedUserId) eventId = null;
      else {
        const [e] = await tx
          .select({ id: leadStageEvent.id })
          .from(leadStageEvent)
          .where(
            and(
              eq(leadStageEvent.studentId, input.studentId),
              eq(leadStageEvent.kind, "assignment"),
            ),
          )
          .orderBy(desc(leadStageEvent.occurredAt), desc(leadStageEvent.id))
          .limit(1);
        eventId = e?.id ?? null;
      }
    } else {
      const [r] = (await tx.execute(
        sql`select app_lead_assign(${input.studentId}::uuid, ${input.userId}::uuid, ${input.note}::text) as id`,
      )) as unknown as { id: string }[];
      eventId = r.id;
      toUserId = input.userId;
    }
  } catch (e) {
    // The error aborts the transaction: return at once.
    const { code, constraint } = pgError(e);
    if (code === "P0002") return fail("not_found");
    if (code === "42501") return fail("auth.forbidden");
    if (code === "23514" && constraint === "lead_assignee_unchanged")
      return fail("leads.assignee_unchanged");
    if (code === "23514" && constraint === "lead_assignee")
      return invalid({ userId: "leads.assignee_not_eligible" });
    throw e;
  }
  const after = await readLead(tx, input.studentId);
  if (eventId !== null) {
    await writeAudit(tx, {
      action: "lead.assigned",
      entityType: "student",
      entityId: input.studentId,
      branchId: current.branchId,
      metadata: {
        eventId,
        fromUserId: current.assignedUserId,
        toUserId,
        mode:
          input.userId === "auto"
            ? "round_robin"
            : ctx.role === "sales"
              ? "take"
              : "manual",
        memoSet: input.note !== null,
      },
      request: deps.request,
    });
  }
  return ok({
    eventId,
    version: after?.version ?? current.version + 1,
    assignedUserId: toUserId,
    unchanged: input.userId === "auto" && toUserId === current.assignedUserId,
  });
}

// ----- markLeadEnrolled (AC4) -------------------------------------------------------------------

/**
 * AC4: called by createEnrolment (slice A) right after the student's status update, in the same
 * transaction. The student is locked by the caller; the lead is locked here (lock order: student,
 * then lead). No authorize(): the caller passed `enrolments.write` and the database checks again.
 * Errors are not caught: the enrolment rolls back.
 */
export async function markLeadEnrolled(
  deps: LeadDeps,
  studentId: string,
  opts?: { importJobId?: string },
): Promise<
  | { moved: false }
  | { moved: true; eventId: string; fromStage: LeadStage; lostReason: LeadLostReason | null }
> {
  const { tx } = deps;
  const [row] = await tx
    .select({ stage: lead.stage, branchId: lead.branchId, lostReason: lead.lostReason })
    .from(lead)
    .where(eq(lead.studentId, studentId))
    .for("update");
  if (!row || row.stage === "enrolled") return { moved: false };
  const [r] = (await tx.execute(
    sql`select app_lead_move(${studentId}::uuid, 'enrolled'::text, null::text, null::text) as id`,
  )) as unknown as { id: string }[];
  await writeAudit(tx, {
    action: "lead.moved",
    entityType: "student",
    entityId: studentId,
    branchId: row.branchId,
    metadata: {
      eventId: r.id,
      fromStage: row.stage,
      toStage: "enrolled",
      lostReason: null,
      automatic: true,
      memoSet: false,
      followUpChanged: false,
      ...(opts?.importJobId ? { importJobId: opts.importJobId } : {}),
    },
    request: deps.request,
  });
  return { moved: true, eventId: r.id, fromStage: row.stage, lostReason: row.lostReason };
}

/**
 * #271: undoes markLeadEnrolled for an enrolment import (defaults row 147). Leaves the lead as it
 * is when someone moved it after the import or the student still has an active enrolment. The
 * lead is locked here; the caller has already locked the student where it restored it.
 */
export async function undoLeadEnrolled(
  deps: LeadDeps,
  studentId: string,
  undo: { eventId: string; fromStage: LeadStage; lostReason: LeadLostReason | null },
  importJobId: string,
): Promise<
  | { restored: true; eventId: string }
  | { restored: false; reason: "not_found" | "moved" | "still_enrolled" }
> {
  const { tx } = deps;
  const [row] = await tx
    .select({ stage: lead.stage, branchId: lead.branchId })
    .from(lead)
    .where(eq(lead.studentId, studentId))
    .for("update");
  if (!row) return { restored: false, reason: "not_found" };
  if (row.stage !== "enrolled") return { restored: false, reason: "moved" };
  const [latest] = await tx
    .select({ id: leadStageEvent.id })
    .from(leadStageEvent)
    .where(and(eq(leadStageEvent.studentId, studentId), eq(leadStageEvent.kind, "stage")))
    .orderBy(desc(leadStageEvent.occurredAt), desc(leadStageEvent.id))
    .limit(1);
  if (!latest || latest.id !== undo.eventId) return { restored: false, reason: "moved" };
  const [active] = await tx
    .select({ id: enrolment.id })
    .from(enrolment)
    .where(and(eq(enrolment.studentId, studentId), eq(enrolment.status, "active")))
    .limit(1);
  if (active) return { restored: false, reason: "still_enrolled" };
  const [r] = (await tx.execute(
    sql`select app_lead_move(${studentId}::uuid, ${undo.fromStage}::text, ${undo.lostReason}::text, null::text) as id`,
  )) as unknown as { id: string }[];
  await writeAudit(tx, {
    action: "lead.moved",
    entityType: "student",
    entityId: studentId,
    branchId: row.branchId,
    metadata: {
      eventId: r.id,
      fromStage: "enrolled",
      toStage: undo.fromStage,
      lostReason: undo.lostReason,
      automatic: true,
      memoSet: false,
      followUpChanged: false,
      importJobId,
    },
    request: deps.request,
  });
  return { restored: true, eventId: r.id };
}

// ----- reads ------------------------------------------------------------------------------------

export type LeadFilters = {
  /** One branch named by the user; must be one of theirs (403 otherwise). */
  branchId?: string | null;
  /** The branch switcher's scope; defaults to every branch of the user. Ignored when `branchId` is given. */
  branchIds?: readonly string[];
  /** A user id, "unassigned" or "me". */
  assigned?: string | null;
  sourceId?: string | null;
  /** `YYYY-MM` in the tenant's time zone: only leads created that month (#157). */
  createdMonth?: string | null;
  followUp?: FollowUpFilter | null;
};
export type LeadListParams = LeadFilters & {
  stage?: LeadStage | null;
  page?: number;
};

const assignee = alias(appUser, "assignee");

const primaryGuardian = (col: "full_name" | "phone") =>
  sql<string | null>`(
  select g.${sql.raw(col)} from ${studentGuardian} sg
    join ${guardian} g on g.tenant_id = sg.tenant_id and g.id = sg.guardian_id
   where sg.tenant_id = ${lead.tenantId} and sg.student_id = ${lead.studentId}
   order by sg.is_primary desc, sg.created_at, g.id limit 1)`.as(
    `guardian_${col}`,
  );

/**
 * AC4, read time (defaults row 153): an open lead whose salesperson is disabled or no longer at
 * the branch. Nothing is changed in the data. Inlined `not exists` of `app_lead_assignee_ok` (0051) so
 * the planner can use the indexes instead of calling the function per row; keep the two in step.
 */
const assigneeInactiveSql = sql<boolean>`(${lead.assignedUserId} is not null
  and ${lead.stage} not in ('enrolled', 'lost')
  and not exists (select 1 from app_user au
                   where au.tenant_id = ${lead.tenantId} and au.id = ${lead.assignedUserId} and au.status = 'active'
                     and (au.role = 'owner'
                          or (au.role in ('sales', 'branch_manager')
                              and exists (select 1 from user_branch ub
                                           where ub.tenant_id = au.tenant_id and ub.user_id = au.id
                                             and ub.branch_id = ${lead.branchId})))))`;

const rowColumns = {
  studentId: lead.studentId,
  studentCode: student.studentCode,
  studentFullName: student.fullName,
  guardianFullName: primaryGuardian("full_name"),
  guardianPhone: primaryGuardian("phone"),
  branchId: lead.branchId,
  stage: lead.stage,
  lostReason: lead.lostReason,
  sourceId: leadSource.id,
  sourceKey: leadSource.systemKey,
  sourceName: leadSource.name,
  assignedId: lead.assignedUserId,
  assignedName: assignee.fullName,
  assigneeInactive: assigneeInactiveSql.as("assignee_inactive"),
  nextFollowUpDate: lead.nextFollowUpDate,
  note: lead.note,
  stageChangedAt: lead.stageChangedAt,
  createdAt: lead.createdAt,
  version: lead.version,
};

type RawRow = {
  studentId: string;
  studentCode: string;
  studentFullName: string;
  guardianFullName: string | null;
  guardianPhone: string | null;
  branchId: string;
  stage: LeadStage;
  lostReason: LeadLostReason | null;
  sourceId: string | null;
  sourceKey: LeadSourceKey | null;
  sourceName: string | null;
  assignedId: string | null;
  assignedName: string | null;
  assigneeInactive: boolean;
  nextFollowUpDate: string | null;
  note: string | null;
  stageChangedAt: Date;
  createdAt: Date;
  version: number;
};

function toRow(r: RawRow, userId: string): LeadRow {
  return {
    studentId: r.studentId,
    studentCode: r.studentCode,
    studentFullName: r.studentFullName,
    guardianFullName: r.guardianFullName,
    guardianPhone: r.guardianPhone,
    branchId: r.branchId,
    stage: r.stage,
    lostReason: r.lostReason,
    source: r.sourceId
      ? { id: r.sourceId, systemKey: r.sourceKey, name: r.sourceName }
      : null,
    assignedUser: r.assignedId
      ? { id: r.assignedId, fullName: r.assignedName ?? "" }
      : null,
    assigneeInactive: r.assigneeInactive,
    nextFollowUpDate: r.nextFollowUpDate,
    note: r.note,
    stageChangedAt: r.stageChangedAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
    version: r.version,
    isOwn: r.assignedId === userId,
  };
}

/** The branches a read covers: an explicit one (403 when not the user's), else the scope or all of theirs. */
function readBranches(ctx: PermissionContext, f: LeadFilters): string[] {
  authorize(ctx, "read", "leads", null, { entity: { type: "tenant" } });
  if (f.branchId) {
    authorize(ctx, "read", "leads", f.branchId, {
      entity: { type: "branch", id: f.branchId },
    });
    return [f.branchId];
  }
  const own = ctx.branchIds.filter((id) => can(ctx, "read", "leads", id));
  return f.branchIds ? f.branchIds.filter((id) => own.includes(id)) : own;
}

function conditions(
  ctx: PermissionContext,
  branchIds: string[],
  f: LeadFilters,
  today: string,
  zone: string,
): SQL[] {
  const where: SQL[] = [inArray(lead.branchId, branchIds)];
  if (f.assigned === "unassigned")
    // Includes open leads of staff who left (AC4): the second half of the badge's rule.
    where.push(
      sql`(${lead.assignedUserId} is null or ${assigneeInactiveSql})`,
    );
  else if (f.assigned === "me") where.push(eq(lead.assignedUserId, ctx.userId));
  else if (f.assigned) where.push(eq(lead.assignedUserId, f.assigned));
  if (f.sourceId) where.push(eq(lead.leadSourceId, f.sourceId));
  if (f.createdMonth) where.push(sql`to_char(${lead.createdAt} at time zone ${zone}::text, 'YYYY-MM') = ${f.createdMonth}`);
  if (f.followUp === "not_set")
    where.push(sql`${lead.nextFollowUpDate} is null`);
  else if (f.followUp) {
    // Dates on a finished lead (enrolled or lost) are no longer to do: only open leads match.
    where.push(sql`${lead.stage} not in ('enrolled', 'lost')`);
    if (f.followUp === "overdue")
      where.push(sql`${lead.nextFollowUpDate} < ${today}::date`);
    if (f.followUp === "today")
      where.push(sql`${lead.nextFollowUpDate} = ${today}::date`);
    if (f.followUp === "next_7_days")
      where.push(
        sql`${lead.nextFollowUpDate} between ${today}::date and ${addDaysIso(today, 7)}::date`,
      );
  }
  return where;
}

/** AC2: the list view, 50 per page, most recently moved first. One statement, under row security. */
export async function listLeads(
  tx: Tx,
  ctx: PermissionContext,
  params: LeadListParams = {},
): Promise<LeadList> {
  const branchIds = readBranches(ctx, params);
  const page = Math.max(1, params.page ?? 1);
  if (branchIds.length === 0) return { items: [], total: 0, page };
  const { today, timeZone } = await tenantToday({ tx }, ctx.tenantId);
  const where = conditions(ctx, branchIds, params, today, timeZone);
  if (params.stage) where.push(eq(lead.stage, params.stage));
  const rows = (await tx
    .select({
      ...rowColumns,
      total: sql<number>`count(*) over ()`.mapWith(Number),
    })
    .from(lead)
    .innerJoin(
      student,
      and(eq(student.tenantId, lead.tenantId), eq(student.id, lead.studentId)),
    )
    .leftJoin(
      leadSource,
      and(
        eq(leadSource.tenantId, lead.tenantId),
        eq(leadSource.id, lead.leadSourceId),
      ),
    )
    .leftJoin(
      assignee,
      and(
        eq(assignee.tenantId, lead.tenantId),
        eq(assignee.id, lead.assignedUserId),
      ),
    )
    .where(and(...where))
    .orderBy(desc(lead.stageChangedAt), asc(lead.studentId))
    .limit(LEAD_LIST_PAGE_SIZE)
    .offset((page - 1) * LEAD_LIST_PAGE_SIZE)) as unknown as (RawRow & {
    total: number;
  })[];
  return {
    items: rows.map((r) => toRow(r, ctx.userId)),
    total: rows[0]?.total ?? 0,
    page,
  };
}

/** AC2: the board, a column per stage, under row security. */
export async function getLeadBoard(
  tx: Tx,
  ctx: PermissionContext,
  params: LeadFilters = {},
): Promise<LeadBoard> {
  const branchIds = readBranches(ctx, params);
  const enabled = await enabledStages(tx);
  const columns = (
    counts: Map<LeadStage, { count: number; items: LeadRow[] }>,
  ) =>
    LEAD_STAGES.flatMap((stage) => {
      const c = counts.get(stage) ?? { count: 0, items: [] };
      const on = enabled.includes(stage);
      // A stage the center does not use shows only while it still holds leads.
      return on || c.count > 0
        ? [{ stage, enabled: on, count: c.count, items: c.items }]
        : [];
    });
  if (branchIds.length === 0) return { columns: columns(new Map()) };
  const { today, timeZone } = await tenantToday({ tx }, ctx.tenantId);
  const where = conditions(ctx, branchIds, params, today, timeZone);
  // Finished stages show the last 30 days only.
  where.push(
    sql`(${lead.stage} not in ('enrolled', 'lost') or ${lead.stageChangedAt} >= now() - make_interval(days => ${LEAD_BOARD_CLOSED_DAYS}))`,
  );
  // One count per stage, then at most 200 cards of each stage that has leads.
  const counts = await tx
    .select({ stage: lead.stage, count: sql<number>`count(*)`.mapWith(Number) })
    .from(lead)
    .where(and(...where))
    .groupBy(lead.stage);
  const byStage = new Map<LeadStage, { count: number; items: LeadRow[] }>();
  for (const { stage, count } of counts) {
    const rows = (await tx
      .select(rowColumns)
      .from(lead)
      .innerJoin(
        student,
        and(
          eq(student.tenantId, lead.tenantId),
          eq(student.id, lead.studentId),
        ),
      )
      .leftJoin(
        leadSource,
        and(
          eq(leadSource.tenantId, lead.tenantId),
          eq(leadSource.id, lead.leadSourceId),
        ),
      )
      .leftJoin(
        assignee,
        and(
          eq(assignee.tenantId, lead.tenantId),
          eq(assignee.id, lead.assignedUserId),
        ),
      )
      .where(and(...where, eq(lead.stage, stage)))
      .orderBy(desc(lead.stageChangedAt), asc(lead.studentId))
      .limit(LEAD_BOARD_COLUMN_CAP)) as RawRow[];
    byStage.set(stage, { count, items: rows.map((r) => toRow(r, ctx.userId)) });
  }
  return { columns: columns(byStage) };
}

/** The lead form's choices and the filter's salespeople. */
export async function getLeadFormOptions(
  tx: Tx,
  ctx: PermissionContext,
): Promise<LeadFormOptions> {
  authorize(ctx, "read", "leads", null, { entity: { type: "tenant" } });
  const visible = ctx.branchIds.filter((id) => can(ctx, "read", "leads", id));
  const writable = new Set(
    ctx.branchIds.filter((id) => can(ctx, "write", "leads", id)),
  );
  const [branches, sources, stages, salespeople] = await Promise.all([
    visible.length === 0
      ? []
      : tx
          .select({ id: branch.id, name: branch.name })
          .from(branch)
          .where(inArray(branch.id, visible))
          .orderBy(asc(branch.code)),
    tx
      .select({
        id: leadSource.id,
        systemKey: leadSource.systemKey,
        name: leadSource.name,
      })
      .from(leadSource)
      .where(eq(leadSource.status, "active"))
      .orderBy(asc(leadSource.sortOrder), asc(leadSource.id)),
    enabledStages(tx),
    visible.length === 0
      ? []
      : (tx.execute(sql`
          select u.id, u.full_name as "fullName", array_agg(b.id::text order by b.id) as "branchIds"
            from app_user u
           cross join unnest(array[${sql.join(
             visible.map((id) => sql`${id}::uuid`),
             sql`, `,
           )}]) as b(id)
           where app_lead_assignee_ok(u.id, b.id)
           group by u.id, u.full_name
           order by u.full_name, u.id`) as unknown as Promise<
          { id: string; fullName: string; branchIds: string[] }[]
        >),
  ]);
  return {
    branches: branches.filter((b) => writable.has(b.id)),
    sources,
    stages,
    salespeople,
    assignmentMode: await getTenantSetting(tx, "leads.assignment_mode"),
  };
}

/** The lead's salesperson for the student profile; null without a lead (or without read access). */
export async function getLeadAssignment(
  tx: Tx,
  studentId: string,
): Promise<LeadAssignment | null> {
  const [row] = await tx
    .select({
      branchId: lead.branchId,
      version: lead.version,
      assignedId: lead.assignedUserId,
      assignedName: assignee.fullName,
      assigneeInactive: assigneeInactiveSql,
    })
    .from(lead)
    .leftJoin(
      assignee,
      and(
        eq(assignee.tenantId, lead.tenantId),
        eq(assignee.id, lead.assignedUserId),
      ),
    )
    .where(eq(lead.studentId, studentId));
  if (!row) return null;
  return {
    branchId: row.branchId,
    version: row.version,
    assignedUser: row.assignedId
      ? { id: row.assignedId, fullName: row.assignedName ?? "" }
      : null,
    assigneeInactive: row.assigneeInactive,
  };
}

/** The lead's current note for the student profile; null without a lead (or without read access, by row security). */
export async function getLeadNote(
  tx: Tx,
  studentId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ note: lead.note })
    .from(lead)
    .where(eq(lead.studentId, studentId));
  return row?.note ?? null;
}

/** AC4: a lead's history for the student profile, newest first. Row security returns `[]` to roles that see no leads. */
export async function getLeadHistory(
  tx: Tx,
  studentId: string,
): Promise<LeadHistoryEvent[]> {
  const from = alias(appUser, "from_user");
  const to = alias(appUser, "to_user");
  const by = alias(appUser, "by_user");
  const rows = await tx
    .select({
      id: leadStageEvent.id,
      kind: leadStageEvent.kind,
      fromStage: leadStageEvent.fromStage,
      toStage: leadStageEvent.toStage,
      lostReason: leadStageEvent.lostReason,
      fromId: leadStageEvent.fromUserId,
      fromName: from.fullName,
      toId: leadStageEvent.toUserId,
      toName: to.fullName,
      byId: leadStageEvent.byUserId,
      byName: by.fullName,
      note: leadStageEvent.note,
      occurredAt: leadStageEvent.occurredAt,
    })
    .from(leadStageEvent)
    .leftJoin(
      from,
      and(
        eq(from.tenantId, leadStageEvent.tenantId),
        eq(from.id, leadStageEvent.fromUserId),
      ),
    )
    .leftJoin(
      to,
      and(
        eq(to.tenantId, leadStageEvent.tenantId),
        eq(to.id, leadStageEvent.toUserId),
      ),
    )
    .leftJoin(
      by,
      and(
        eq(by.tenantId, leadStageEvent.tenantId),
        eq(by.id, leadStageEvent.byUserId),
      ),
    )
    .where(eq(leadStageEvent.studentId, studentId))
    .orderBy(desc(leadStageEvent.occurredAt), desc(leadStageEvent.id));
  const user = (id: string | null, name: string | null) =>
    id ? { id, fullName: name ?? "" } : null;
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    fromStage: r.fromStage,
    toStage: r.toStage,
    lostReason: r.lostReason,
    fromUser: user(r.fromId, r.fromName),
    toUser: user(r.toId, r.toName),
    byUser: user(r.byId, r.byName),
    note: r.note,
    occurredAt: r.occurredAt,
  }));
}

// Waiting list of a planned class and the class opening (issue #145, defaults rows 24, 41, 213 and
// 275-280). Contract: docs/specs/architecture.md section 4 "Migrated: waiting list and class
// opening". Rules:
// - The list is 0087's `waiting_list_entry` (branch-scoped student records); a lead is a student with
//   status `lead`. Owner, branch manager and sales of the class's branch read and manage it
//   (`waiting_lists`); only the owner and the branch manager confirm an opening (`class_opening`).
//   Accountant, HR and teacher are refused (403) before anything is read; a class or entry the
//   caller cannot see (another tenant or branch) is `not_found`.
// - Writers lock the class row first; then session rows (regeneration), roster rows (#39, #144),
//   waiting entries, the trigger's advisory lock and the notifications, in that order everywhere.
// - Adding is ONE insert for the whole batch, so the database's statement trigger sees the batch and
//   alerts the branch's managers and sales once when the list reaches the class minimum.
// - Offered enrolment is a reversible mark; automatic enrolment is out of scope (row 280).
import { escapeLike } from "@/lib/sql/like";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { classPattern, schoolClass, student, waitingListEntry, type Tx } from "@/db";
import {
  auditClashOverride,
  createProposal,
  fieldErrors,
  gateClashes,
  lockTeacherAssignment,
  guardFailure,
  hasSessions,
  isRoomTaken,
  pgError,
  references,
  roomTakenFailure,
  sessionReadiness,
  tenantTimeZone,
  type ClassDeps,
} from "@/features/classes/service";
import { classSessionHooks, ScheduleLockedError } from "@/features/classes/sessions";
import { toHhMm } from "@/features/classes/pattern";
import type { Clash } from "@/features/clashes/types";
import { CLASH_OVERRIDE_REASON_CODES, writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { authorize, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { candidateProblem, crossedMinimum, minimumReached } from "./rules";
import {
  MAX_ADD_PER_CALL,
  MAX_NOTE_LENGTH,
  MAX_OFFER_PER_CALL,
  MAX_OPENING_OFFERS,
  MAX_PAST_ENTRIES,
  MAX_WAITING_CANDIDATES,
  type WaitingAdded,
  type WaitingCandidate,
  type WaitingEntry,
  type WaitingList,
} from "./types";

export type WaitingDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

const entity = (classId?: string) => ({ entity: { type: "class" as const, id: classId } });
const lower = (id: string) => id.toLowerCase();
const distinct = (xs: string[]) => new Set(xs.map(lower)).size === xs.length;
const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();

type ClassRow = {
  id: string;
  branchId: string;
  courseId: string;
  status: "planned" | "open" | "finished" | "cancelled";
  startDate: string;
  minStudents: number | null;
  maxStudents: number;
  version: number;
  roomId: string | null;
};

/** The class (locked when `lock`: a planner of its branch, by RLS), or null when the caller cannot see it. */
async function loadClass(tx: Tx, ctx: PermissionContext, classId: string, lock: boolean): Promise<ClassRow | null> {
  const q = tx
    .select({
      id: schoolClass.id,
      branchId: schoolClass.branchId,
      courseId: schoolClass.courseId,
      status: schoolClass.status,
      startDate: schoolClass.startDate,
      minStudents: schoolClass.minStudents,
      maxStudents: schoolClass.maxStudents,
      version: schoolClass.version,
      roomId: schoolClass.roomId,
    })
    .from(schoolClass)
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, classId)));
  const [row] = lock ? await q.for("update") : await q;
  return row ?? null;
}

async function waitingCountOf(tx: Tx, ctx: PermissionContext, classId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(waitingListEntry)
    .where(and(eq(waitingListEntry.tenantId, ctx.tenantId), eq(waitingListEntry.classId, classId), eq(waitingListEntry.status, "waiting")));
  return row?.n ?? 0;
}

type EntryRow = {
  id: string;
  version: number;
  student_id: string;
  student_code: string;
  full_name: string;
  student_status: "lead" | "enrolled" | "left";
  note: string | null;
  added_at: Date | string;
  offered_at: Date | string | null;
  offered_by_name: string | null;
  status: "waiting" | "placed" | "withdrawn";
  enrolment_id: string | null;
  status_changed_at: Date | string | null;
};

function toEntry(r: EntryRow, position: number | null): WaitingEntry {
  return {
    id: r.id,
    version: r.version,
    studentId: r.student_id,
    studentCode: r.student_code,
    fullName: r.full_name,
    studentStatus: r.student_status,
    note: r.note,
    addedAt: iso(r.added_at),
    offeredAt: r.offered_at ? iso(r.offered_at) : null,
    offeredByName: r.offered_by_name,
    status: r.status,
    enrolmentId: r.enrolment_id,
    position,
  };
}

// -------------------------------------------------------------------------------------------
// Reads

/** The class's waiting list: the queue with positions and the last placed or withdrawn entries. */
export async function getWaitingList(tx: Tx, ctx: PermissionContext, raw: unknown, now: Date = new Date()): Promise<Result<WaitingList>> {
  authorize(ctx, "read", "waiting_lists", null, entity());
  const parsed = z.strictObject({ classId: z.uuid() }).safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const classId = lower(parsed.data.classId);
  const cls = await loadClass(tx, ctx, classId, false);
  if (!cls) return fail("not_found");
  authorize(ctx, "read", "waiting_lists", cls.branchId, entity(cls.id));
  const today = todayIn(await tenantTimeZone(tx, ctx.tenantId), now);

  const [facts] = (await tx.execute(sql`select
      exists (select 1 from class_session s where s.tenant_id = ${ctx.tenantId} and s.class_id = ${classId}::uuid) as has_sessions,
      (select count(*)::int from class_enrolment ce where ce.tenant_id = ${ctx.tenantId} and ce.class_id = ${classId}::uuid
        and (ce.left_on is null or ce.left_on >= ${today}::date)) as roster_count`)) as unknown as { has_sessions: boolean; roster_count: number }[];

  const select = sql`select w.id::text, w.version, w.student_id::text, s.student_code, s.full_name, s.status as student_status, w.note, w.added_at,
      w.offered_at, u.full_name as offered_by_name, w.status, w.status_changed_at,
      (select e.id::text from enrolment e where e.tenant_id = w.tenant_id and e.student_id = w.student_id and e.course_id = ${cls.courseId}::uuid
         and e.branch_id = ${cls.branchId}::uuid and e.status = 'active' order by e.created_at, e.id limit 1) as enrolment_id
    from waiting_list_entry w
    join student s on s.tenant_id = w.tenant_id and s.id = w.student_id
    left join app_user u on u.tenant_id = w.tenant_id and u.id = w.offered_by`;
  const waitingRows = (await tx.execute(
    sql`${select} where w.tenant_id = ${ctx.tenantId} and w.class_id = ${classId}::uuid and w.status = 'waiting' order by w.added_at, w.id`,
  )) as unknown as EntryRow[];
  const pastRows = (await tx.execute(
    sql`${select} where w.tenant_id = ${ctx.tenantId} and w.class_id = ${classId}::uuid and w.status <> 'waiting'
      order by w.status_changed_at desc nulls last, w.id limit ${MAX_PAST_ENTRIES}`,
  )) as unknown as EntryRow[];

  const unscheduled = cls.status === "planned" && !facts.has_sessions;
  const planned = cls.status === "planned";
  const canWrite = (resource: "waiting_lists" | "class_opening") => {
    try {
      authorize(ctx, "write", resource, cls.branchId, entity(cls.id));
      return true;
    } catch {
      return false;
    }
  };
  return ok({
    class: {
      id: cls.id,
      status: cls.status,
      courseId: cls.courseId,
      startDate: cls.startDate,
      minStudents: cls.minStudents,
      maxStudents: cls.maxStudents,
      unscheduled,
    },
    waiting: waitingRows.map((r, i) => toEntry(r, i + 1)),
    past: pastRows.map((r) => toEntry(r, null)),
    waitingCount: waitingRows.length,
    minimumReached: minimumReached(waitingRows.length, cls.minStudents),
    rosterCount: facts.roster_count,
    canEdit: planned && canWrite("waiting_lists"),
    canWithdraw: canWrite("waiting_lists"),
    canConfirm: unscheduled && canWrite("class_opening"),
  });
}

const searchSchema = z.strictObject({
  classId: z.uuid(),
  q: z
    .string()
    .max(100)
    .optional()
    .transform((s) => (s ?? "").normalize("NFC").trim().replace(/\s+/g, " ")),
});

/**
 * Students the add dialog offers: leads and enrolled students of the class's branch, not waiting for
 * this class and without an open place on its roster; by name (accent- and case-insensitive) or code.
 */
export async function searchWaitingCandidates(
  tx: Tx,
  ctx: PermissionContext,
  raw: unknown,
  now: Date = new Date(),
): Promise<Result<{ candidates: WaitingCandidate[]; more: boolean }>> {
  authorize(ctx, "write", "waiting_lists", null, entity());
  const parsed = searchSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const classId = lower(parsed.data.classId);
  const cls = await loadClass(tx, ctx, classId, false);
  if (!cls) return fail("not_found");
  authorize(ctx, "write", "waiting_lists", cls.branchId, entity(cls.id));
  const today = todayIn(await tenantTimeZone(tx, ctx.tenantId), now);
  const q = parsed.data.q;
  const like = `%${escapeLike(q)}%`;
  const rows = (await tx.execute(sql`select s.id::text as student_id, s.student_code, s.full_name, s.status
      from student s
     where s.tenant_id = ${ctx.tenantId} and s.branch_id = ${cls.branchId}::uuid and s.status in ('lead', 'enrolled')
       and not exists (select 1 from waiting_list_entry w where w.tenant_id = s.tenant_id and w.class_id = ${classId}::uuid and w.student_id = s.id and w.status = 'waiting')
       and not exists (select 1 from class_enrolment ce where ce.tenant_id = s.tenant_id and ce.class_id = ${classId}::uuid and ce.student_id = s.id
                        and (ce.left_on is null or ce.left_on >= ${today}::date))
       ${q ? sql`and (app_fold_text(s.full_name) like app_fold_text(${like}) or lower(s.student_code) like lower(${like}))` : sql``}
     order by s.full_name, s.student_code, s.id
     limit ${MAX_WAITING_CANDIDATES + 1}`)) as unknown as { student_id: string; student_code: string; full_name: string; status: "lead" | "enrolled" }[];
  return ok({
    candidates: rows.slice(0, MAX_WAITING_CANDIDATES).map((r) => ({ studentId: r.student_id, studentCode: r.student_code, fullName: r.full_name, status: r.status })),
    more: rows.length > MAX_WAITING_CANDIDATES,
  });
}

// -------------------------------------------------------------------------------------------
// Add

const noteSchema = z
  .string()
  .max(MAX_NOTE_LENGTH * 2)
  .transform((s) => s.normalize("NFC").trim())
  .pipe(z.string().max(MAX_NOTE_LENGTH))
  .nullish()
  .transform((s) => (s ? s : null));

const addSchema = z.strictObject({
  classId: z.uuid(),
  studentIds: z.array(z.uuid()).min(1).max(MAX_ADD_PER_CALL).refine(distinct, "duplicate"),
  note: noteSchema,
});

/** Puts students (leads or enrolled) at the end of the class's queue: all or none, one INSERT. */
export async function addToWaitingList(deps: WaitingDeps, ctx: PermissionContext, raw: unknown): Promise<Result<WaitingAdded>> {
  authorize(ctx, "write", "waiting_lists", null, entity());
  const parsed = addSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const { tx } = deps;
  const classId = lower(parsed.data.classId);
  const ids = parsed.data.studentIds.map(lower);
  const cls = await loadClass(tx, ctx, classId, true);
  if (!cls) return fail("not_found");
  authorize(ctx, "write", "waiting_lists", cls.branchId, entity(cls.id));
  if (cls.status !== "planned") return fail("waiting_list.class_not_planned");
  const today = todayIn(await tenantTimeZone(tx, ctx.tenantId), deps.now?.() ?? new Date());
  return insertWaitingEntries(tx, ctx, cls, ids, { today, note: parsed.data.note, request: deps.request });
}

/**
 * The shared insert of `addToWaitingList` and the next-level confirmation (#146): the same student
 * checks (RLS: students of the caller's branches, branch, status, already waiting, already on the
 * roster), ONE insert for the batch, the `waiting_list.added` audit per entry. With `offer` the new
 * entries are marked offered enrolment at once (a second statement: the database sets `offered_at`
 * only on an update) and `waiting_list.offered` is audited with `via`. The caller holds the class lock
 * and has checked that the class is planned and the caller's rights.
 */
export async function insertWaitingEntries(
  tx: Tx,
  ctx: PermissionContext,
  cls: { id: string; branchId: string; minStudents: number | null },
  ids: string[],
  opts: { today: string; note?: string | null; offer?: boolean; via?: "next_level"; request?: AuditRequest },
): Promise<Result<WaitingAdded>> {
  const { today } = opts;
  const note = opts.note ?? null;
  // RLS: students of the caller's branches only; another tenant's or branch's id is not found.
  const students = await tx
    .select({ id: student.id, branchId: student.branchId, status: student.status })
    .from(student)
    .where(and(eq(student.tenantId, ctx.tenantId), inArray(student.id, ids)));
  if (students.length !== ids.length) return fail("not_found");
  const [{ waiting, roster }] = (await tx.execute(sql`select
      coalesce(array(select w.student_id::text from waiting_list_entry w where w.tenant_id = ${ctx.tenantId} and w.class_id = ${cls.id}::uuid
        and w.status = 'waiting' and w.student_id = any(${`{${ids.join(",")}}`}::uuid[])), '{}') as waiting,
      coalesce(array(select ce.student_id::text from class_enrolment ce where ce.tenant_id = ${ctx.tenantId} and ce.class_id = ${cls.id}::uuid
        and ce.student_id = any(${`{${ids.join(",")}}`}::uuid[]) and (ce.left_on is null or ce.left_on >= ${today}::date)), '{}') as roster`)) as unknown as {
    waiting: string[];
    roster: string[];
  }[];
  const waitingSet = new Set(waiting);
  const rosterSet = new Set(roster);
  const problems = students.map((s) =>
    candidateProblem({
      studentBranchId: s.branchId,
      classBranchId: cls.branchId,
      studentStatus: s.status,
      alreadyWaiting: waitingSet.has(s.id),
      onRoster: rosterSet.has(s.id),
    }),
  );
  // The refusal that comes first in the rules' order, over every student of the batch.
  const order = ["waiting_list.student_other_branch", "waiting_list.student_left", "waiting_list.already_waiting", "waiting_list.already_in_class"] as const;
  for (const code of order) if (problems.includes(code)) return fail(code);

  const before = await waitingCountOf(tx, ctx, cls.id);
  let inserted: { id: string; studentId: string }[];
  try {
    inserted = await tx.transaction(async (sp) => {
      const rows = await sp
        .insert(waitingListEntry)
        .values(ids.map((studentId) => ({ tenantId: ctx.tenantId, branchId: cls.branchId, classId: cls.id, studentId, note })))
        .returning({ id: waitingListEntry.id, studentId: waitingListEntry.studentId });
      if (opts.offer) {
        await sp
          .update(waitingListEntry)
          .set({ offeredAt: sql`now()` })
          .where(and(eq(waitingListEntry.tenantId, ctx.tenantId), inArray(waitingListEntry.id, rows.map((r) => r.id))));
      }
      return rows;
    });
  } catch (e) {
    const c = pgError(e);
    if (c.code === "23505" && c.constraint_name === "waiting_list_entry_tenant_class_student_waiting_key") return fail("waiting_list.already_waiting");
    throw e;
  }
  const after = before + inserted.length;
  const reached = crossedMinimum({ before, after, minStudents: cls.minStudents });
  const statusOf = new Map(students.map((s) => [s.id, s.status]));
  for (const row of inserted) {
    await writeAudit(tx, {
      action: "waiting_list.added",
      entityType: "waiting_list_entry",
      entityId: row.id,
      branchId: cls.branchId,
      metadata: { classId: cls.id, studentId: row.studentId, status: statusOf.get(row.studentId) ?? "lead", waitingCount: after, minimumReached: reached },
      request: opts.request,
    });
    if (opts.offer) {
      await writeAudit(tx, {
        action: "waiting_list.offered",
        entityType: "waiting_list_entry",
        entityId: row.id,
        branchId: cls.branchId,
        metadata: { classId: cls.id, studentId: row.studentId, via: opts.via ?? "manual" },
        request: opts.request,
      });
    }
  }
  return ok({ added: inserted.length, waitingCount: after, minimumReached: reached });
}

// -------------------------------------------------------------------------------------------
// Withdraw and offer

const withdrawSchema = z.strictObject({ classId: z.uuid(), entryId: z.uuid(), version: z.coerce.number().int().min(1) });

/** Takes a waiting entry off the list (the entry stays, status `withdrawn`). Works on a class of any status. */
export async function withdrawFromWaitingList(deps: WaitingDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "waiting_lists", null, entity());
  const parsed = withdrawSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const { tx } = deps;
  const classId = lower(parsed.data.classId);
  const entryId = lower(parsed.data.entryId);
  const cls = await loadClass(tx, ctx, classId, true);
  if (!cls) return fail("not_found");
  authorize(ctx, "write", "waiting_lists", cls.branchId, entity(cls.id));
  const [entry] = await tx
    .select({ id: waitingListEntry.id, version: waitingListEntry.version, status: waitingListEntry.status, studentId: waitingListEntry.studentId })
    .from(waitingListEntry)
    .where(and(eq(waitingListEntry.tenantId, ctx.tenantId), eq(waitingListEntry.classId, cls.id), eq(waitingListEntry.id, entryId)))
    .for("update");
  if (!entry) return fail("not_found");
  if (entry.version !== parsed.data.version) return fail("conflict.stale");
  if (entry.status !== "waiting") return fail("waiting_list.entry_not_waiting");
  try {
    const updated = await tx.transaction((sp) =>
      sp
        .update(waitingListEntry)
        .set({ status: "withdrawn", version: sql`${waitingListEntry.version} + 1` })
        .where(and(eq(waitingListEntry.tenantId, ctx.tenantId), eq(waitingListEntry.id, entry.id), eq(waitingListEntry.version, parsed.data.version)))
        .returning({ id: waitingListEntry.id }),
    );
    if (updated.length !== 1) return fail("conflict.stale");
  } catch (e) {
    const c = pgError(e);
    if (c.code === "23514" && c.constraint_name === "waiting_list_entry_status_change") return fail("waiting_list.entry_not_waiting");
    throw e;
  }
  await writeAudit(tx, {
    action: "waiting_list.withdrawn",
    entityType: "waiting_list_entry",
    entityId: entry.id,
    branchId: cls.branchId,
    metadata: { classId: cls.id, studentId: entry.studentId },
    request: deps.request,
  });
  return ok({ id: entry.id });
}

const offerSchema = z.strictObject({
  classId: z.uuid(),
  entryIds: z.array(z.uuid()).min(1).max(MAX_OFFER_PER_CALL).refine(distinct, "duplicate"),
  offered: z.boolean(),
});

/** Marks (or clears the mark of) "offered enrolment" by hand. The mark is reversible. */
export async function setWaitingOffer(deps: WaitingDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ changed: number }>> {
  authorize(ctx, "write", "waiting_lists", null, entity());
  const parsed = offerSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const { tx } = deps;
  const classId = lower(parsed.data.classId);
  const ids = parsed.data.entryIds.map(lower);
  const cls = await loadClass(tx, ctx, classId, true);
  if (!cls) return fail("not_found");
  authorize(ctx, "write", "waiting_lists", cls.branchId, entity(cls.id));
  if (cls.status !== "planned") return fail("waiting_list.class_not_planned");
  const found = await tx
    .select({ id: waitingListEntry.id, status: waitingListEntry.status })
    .from(waitingListEntry)
    .where(and(eq(waitingListEntry.tenantId, ctx.tenantId), eq(waitingListEntry.classId, cls.id), inArray(waitingListEntry.id, ids)));
  if (found.length !== ids.length) return fail("not_found");
  if (found.some((e) => e.status !== "waiting")) return fail("waiting_list.entry_not_waiting");
  let changed: { id: string; studentId: string }[];
  try {
    changed = await tx.transaction((sp) =>
      sp
        .update(waitingListEntry)
        .set({ offeredAt: parsed.data.offered ? sql`now()` : null })
        .where(
          and(
            eq(waitingListEntry.tenantId, ctx.tenantId),
            eq(waitingListEntry.classId, cls.id),
            inArray(waitingListEntry.id, ids),
            parsed.data.offered ? isNull(waitingListEntry.offeredAt) : isNotNull(waitingListEntry.offeredAt),
          ),
        )
        .returning({ id: waitingListEntry.id, studentId: waitingListEntry.studentId }),
    );
  } catch (e) {
    const c = pgError(e);
    if (c.code === "23514" && c.constraint_name === "waiting_list_entry_offer_not_waiting") return fail("waiting_list.entry_not_waiting");
    throw e;
  }
  for (const row of changed) {
    await writeAudit(tx, {
      action: parsed.data.offered ? "waiting_list.offered" : "waiting_list.offer_cleared",
      entityType: "waiting_list_entry",
      entityId: row.id,
      branchId: cls.branchId,
      metadata: parsed.data.offered ? { classId: cls.id, studentId: row.studentId, via: "manual" } : { classId: cls.id, studentId: row.studentId },
      request: deps.request,
    });
  }
  return ok({ changed: changed.length });
}

// -------------------------------------------------------------------------------------------
// Class opening (AC3)

const openingSchema = z.strictObject({
  classId: z.uuid(),
  version: z.coerce.number().int().min(1),
  startDate: z.iso.date(),
  teacherId: z.uuid(),
  roomId: z.uuid(),
  offerEntryIds: z.array(z.uuid()).max(MAX_OPENING_OFFERS).refine(distinct, "duplicate"),
  clashOverride: z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish(),
});

export type ClassOpened = {
  classId: string;
  /** Sessions generated. */
  sessions: number;
  plannedEndDate: string | null;
  /** Waiting entries marked as offered enrolment. */
  offered: number;
  clashWarnings: Clash[];
  overRoomCapacity: boolean;
};

/**
 * The manager confirms start date, teacher and room of an unscheduled planned class: the sessions
 * are generated with the class's pattern and the chosen waiting entries are marked offered. The
 * class stays `planned` (row 279); a confirmation below the minimum is allowed.
 */
export async function confirmClassOpening(deps: ClassDeps, ctx: PermissionContext, raw: unknown): Promise<Result<ClassOpened>> {
  authorize(ctx, "write", "class_opening", null, entity());
  const parsed = openingSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const { tx } = deps;
  const classId = lower(input.classId);
  const entryIds = input.offerEntryIds.map(lower);
  const teacherId = lower(input.teacherId);
  const roomId = lower(input.roomId);
  const cls = await loadClass(tx, ctx, classId, true);
  if (!cls) return fail("not_found");
  authorize(ctx, "write", "class_opening", cls.branchId, entity(cls.id));
  if (cls.version !== input.version) return fail("conflict.stale");
  if (cls.status !== "planned") return fail("waiting_list.class_not_planned");
  if (await hasSessions(tx, ctx, cls.id)) return fail("class_opening.already_scheduled");

  const slots = (
    await tx
      .select({ weekday: classPattern.weekday, startTime: classPattern.startTime, endTime: classPattern.endTime })
      .from(classPattern)
      .where(and(eq(classPattern.tenantId, ctx.tenantId), eq(classPattern.classId, cls.id)))
  ).map((s) => ({ weekday: s.weekday, startTime: toHhMm(s.startTime), endTime: toHhMm(s.endTime) }));

  const refs = await references(tx, ctx, cls.branchId, teacherId, roomId);
  if (!refs) return fail("not_found");
  const notReady = await sessionReadiness(tx, ctx, cls.branchId, teacherId, roomId);
  if (notReady) return notReady;
  const proposal = await createProposal(tx, ctx, {
    classId: cls.id, // students already placed on the roster are checked too (#395)
    branchId: cls.branchId,
    courseId: cls.courseId,
    startDate: input.startDate,
    slots,
    teacherId,
    roomId,
    maxStudents: cls.maxStudents,
  });
  await lockTeacherAssignment(tx, ctx.tenantId, teacherId);
  const gate = await gateClashes(tx, ctx, proposal, input.clashOverride);
  if (gate.failure) return gate.failure;

  // The entries to offer: of this class and still waiting (read now, updated after the sessions).
  const chosen =
    entryIds.length === 0
      ? []
      : await tx
          .select({ id: waitingListEntry.id, status: waitingListEntry.status, studentId: waitingListEntry.studentId })
          .from(waitingListEntry)
          .where(and(eq(waitingListEntry.tenantId, ctx.tenantId), eq(waitingListEntry.classId, cls.id), inArray(waitingListEntry.id, entryIds)));
  if (chosen.length !== entryIds.length) return fail("not_found");
  if (chosen.some((e) => e.status !== "waiting")) return fail("waiting_list.entry_not_waiting");

  let result: { created: number; plannedEndDate: string | null; offered: { id: string; studentId: string }[] };
  try {
    result = await tx.transaction(async (sp) => {
      const updated = await sp
        .update(schoolClass)
        .set({ teacherId, roomId, startDate: input.startDate, version: sql`${schoolClass.version} + 1` })
        .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, cls.id), eq(schoolClass.version, input.version)))
        .returning({ id: schoolClass.id });
      // 0 rows although the row is locked: the database's policy refused it.
      if (updated.length !== 1) {
        throw new ForbiddenError({ ctx, action: "write", resource: "class_opening", branchId: cls.branchId, reason: "role", ...entity(cls.id) });
      }
      const generated = await (deps.sessions ?? classSessionHooks).regenerate(sp, ctx, { classId: cls.id, reason: "created", request: deps.request });
      const offered =
        entryIds.length === 0
          ? []
          : await sp
              .update(waitingListEntry)
              .set({ offeredAt: sql`now()` })
              .where(and(eq(waitingListEntry.tenantId, ctx.tenantId), eq(waitingListEntry.classId, cls.id), inArray(waitingListEntry.id, entryIds)))
              .returning({ id: waitingListEntry.id, studentId: waitingListEntry.studentId });
      await writeAudit(sp, {
        action: "class.opening_confirmed",
        entityType: "class",
        entityId: cls.id,
        branchId: cls.branchId,
        metadata: { teacherId, roomId, startDate: input.startDate, created: generated.created, plannedEndDate: generated.plannedEndDate, offered: offered.length },
        request: deps.request,
      });
      await auditClashOverride(sp, gate, { id: cls.id, branchId: cls.branchId }, "opening_confirmed", deps.request);
      for (const row of offered) {
        await writeAudit(sp, {
          action: "waiting_list.offered",
          entityType: "waiting_list_entry",
          entityId: row.id,
          branchId: cls.branchId,
          metadata: { classId: cls.id, studentId: row.studentId, via: "opening" },
          request: deps.request,
        });
      }
      return { created: generated.created, plannedEndDate: generated.plannedEndDate, offered };
    });
  } catch (e) {
    if (e instanceof ScheduleLockedError) return fail("conflict.stale");
    if (isRoomTaken(e)) return roomTakenFailure(tx, ctx, proposal);
    const c = pgError(e);
    if (c.code === "23514" && c.constraint_name === "waiting_list_entry_offer_not_waiting") return fail("waiting_list.entry_not_waiting");
    const known = guardFailure(e);
    if (known) return known;
    throw e;
  }
  return ok({
    classId: cls.id,
    sessions: result.created,
    plannedEndDate: result.plannedEndDate,
    offered: result.offered.length,
    clashWarnings: gate.warnings,
    overRoomCapacity: refs.roomCapacity !== null && cls.maxStudents > refs.roomCapacity,
  });
}

// -------------------------------------------------------------------------------------------
// Placed

/**
 * Called by #39 `addStudentsToClass` and #144 `moveStudentToClass` after their insert, in the same
 * transaction: the students' waiting entries for this class become `placed`. Not behind the flag (no
 * screen of its own); a trial place (#154) never calls it. Returns how many entries were marked.
 */
export async function markWaitingPlaced(
  tx: Tx,
  ctx: PermissionContext,
  input: { classId: string; placed: { studentId: string; classEnrolmentId: string }[]; request?: AuditRequest },
): Promise<number> {
  if (input.placed.length === 0) return 0;
  const byStudent = new Map(input.placed.map((p) => [p.studentId, p.classEnrolmentId]));
  const rows = await tx
    .update(waitingListEntry)
    .set({ status: "placed", version: sql`${waitingListEntry.version} + 1` })
    .where(
      and(
        eq(waitingListEntry.tenantId, ctx.tenantId),
        eq(waitingListEntry.classId, input.classId),
        inArray(waitingListEntry.studentId, [...byStudent.keys()]),
        eq(waitingListEntry.status, "waiting"),
      ),
    )
    .returning({ id: waitingListEntry.id, studentId: waitingListEntry.studentId, branchId: waitingListEntry.branchId });
  for (const row of rows) {
    await writeAudit(tx, {
      action: "waiting_list.placed",
      entityType: "waiting_list_entry",
      entityId: row.id,
      branchId: row.branchId,
      metadata: { classId: input.classId, studentId: row.studentId, classEnrolmentId: byStudent.get(row.studentId)! },
      request: input.request,
    });
  }
  return rows.length;
}

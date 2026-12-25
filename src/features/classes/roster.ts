// Class roster (issue #39): who is in a class, placing students with an active enrolment in
// the class's course, and taking them off with a left date. Rules:
// - Add and remove: the owner, branch managers and sales of the class's branch (permission map
//   `classes` write, defaults row 41; class_enrolment_plan_* check the role again). Accountant,
//   HR and teachers are refused (403, audited by handleStaffAction). A class the user cannot
//   see (another center, another branch) is `not_found`; an enrolment the user cannot see
//   (another center, or a branch the user does not have) too. An enrolment the user sees at
//   another branch than the class's is `classes.student_other_branch` (422, AC6).
// - Candidates (AC1): enrolments of the class's branch and course, status active, with no
//   roster row in this class and none in another class that is open or not left by today.
//   Search by name (accent- and case-insensitive, app_fold_text) or student code.
// - Joined date (AC2, defaults row 89): default today or the class start date, whichever is
//   later (./roster-rules.ts). Owners and branch managers may back-date it down to the class
//   start; sales not before today. Not after the class's planned end date (no end date: one
//   year after today or the class start). app_session_roster puts the student on every session
//   from that day (joined_on..left_on, both inclusive, tenant time zone).
// - Capacity (AC3, defaults row 24): the class row is locked (FOR UPDATE) and the roster rows
//   on or after the joined date are counted, so concurrent adds queue and cannot both pass the
//   limit. Nobody passes the room capacity; owners and branch managers pass the class maximum
//   with a reason code (OVERRIDE_REASON_CODES, stored in the audit entry), sales never.
// - Remove (AC4): a left date, the last day on the roster (default today); not before the
//   joined date or the last session with attendance. A left date already set may only move
//   earlier (a later one would bypass the capacity check); the class row is locked as for an
//   add. Attendance rows are never touched.
// - Roster (AC5, AC7): names, codes and dates only, never tuition. A teacher of the class gets
//   names and codes from app_class_roster (defaults row 23); HR gets no roster.
// - Clashes (#604, defaults row 24 and 259): once the class has sessions, the students' other
//   classes are checked from the joined date on, with the same engine and panel as editing a
//   class (student kind only). A role outside `schedule.clash_override_roles` (sales by default)
//   sees the clash and a manager must add the student; the others pick a reason (clashOverride),
//   audited as `class.clash_overridden` via `roster_added`. A class without sessions: no check.
// - The database checks again: class_enrolment_course_guard (course, active enrolment, no
//   overlapping rows of one enrolment: 23P01), class_enrolment_tenant_enrolment_open_key
//   (23505). Their refusals answer the same codes as the checks here. Defaults used: rows 23,
//   24, 41 and 88.
import { mergedRecordFailure } from "@/lib/sql/merged-record";
import { escapeLike } from "@/lib/sql/like";
import { and, asc, eq, gte, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { classEnrolment, classSession, enrolment, room, schoolClass, student, tenant, type ClassEnrolmentTag, type Tx } from "@/db";
import { checkClashes } from "@/features/clashes/service";
import { MAX_PROPOSED_SESSIONS, type ClashDraft, type ClashReport } from "@/features/clashes/types";
import { getTenantSettings } from "@/lib/settings";
import { CLASH_OVERRIDE_REASON_CODES, OVERRIDE_REASON_CODES, writeAudit, type AuditRequest, type OverrideReasonCode } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { authorize, can, type PermissionContext } from "@/lib/permissions/map";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { markWaitingPlaced } from "@/features/waiting-list/service";
import { auditClashOverride, gateClashes, type Proposal } from "./service";
import {
  canOverrideMaximum,
  capacityDecision,
  defaultJoinDate,
  joinedDateBounds,
  joinedDateProblem,
  leftDateProblem,
  MAX_STUDENTS_PER_ADD,
  rosterLimit,
} from "./roster-rules";

/** Candidates returned per search (the dialog asks for a narrower search beyond that). */
export const MAX_CANDIDATES = 50;

export type RosterMember = {
  /** The class_enrolment row. */
  id: string;
  studentId: string;
  studentCode: string;
  fullName: string;
  /** Null for a teacher (names and codes only, defaults row 23). */
  joinedOn: string | null;
  leftOn: string | null;
  /** `trial` marks a lead's trial place (one day, #154); office roles only (a teacher's class roster leaves them out). */
  tag: ClassEnrolmentTag;
  /** "Moved from class X on D" (#144): set on a place that started with a move; office roles only. */
  movedFrom?: MoveNote | null;
  /** "Moved to class Y from D" (#144): set on a place the student was moved out of. */
  movedTo?: MoveNote | null;
};

/** The other class of a move (code and name) and the first day in the new class. */
export type MoveNote = { classId: string; classCode: string; className: string; date: string };

export type ClassRoster = {
  /** On the roster today or joining later. */
  current: RosterMember[];
  /** Left before today (office roles only; empty for a teacher). */
  past: RosterMember[];
  /** Whether this user may add and remove students. */
  canEdit: boolean;
  /** Names and codes only (a teacher). */
  namesOnly: boolean;
  /** Default joined date for the add dialog. */
  defaultJoinedOn: string;
  /** Joined dates this user may choose (defaults row 89). */
  joinedOnMin: string;
  joinedOnMax: string;
  /** Whether this user may go past the class maximum with a reason. */
  canOverride: boolean;
};

export type RosterCandidate = { enrolmentId: string; studentCode: string; fullName: string };

export type RosterDeps = { tx: Tx; request?: AuditRequest; now?: () => Date; jobs?: JobSender };

/** Refusals name the class (the denial log has no roster-row entity). */
export const entity = (classId?: string) => ({ entity: { type: "class" as const, id: classId } });

type PgError = { code?: string; constraint_name?: string; message?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

/** The database's refusals of a roster write, as this module's codes (others rethrow). */
export function rosterGuardFailure(e: unknown): Result<never> | null {
  // A merged student is not "not eligible": say so (0159 trigger, #529).
  const merged = mergedRecordFailure(e);
  if (merged) return merged;
  const c = pgError(e);
  // One open row per enrolment, or overlapping rows of one enrolment (trigger, 23P01).
  if (c.code === "23P01" || (c.code === "23505" && c.constraint_name === "class_enrolment_tenant_enrolment_open_key")) {
    return fail("classes.student_in_class");
  }
  if (c.code === "23505" && c.constraint_name === "class_enrolment_tenant_class_enrolment_key") return fail("classes.student_in_class");
  // class_enrolment_course_guard: wrong course, or the enrolment is not active.
  if (c.code === "23514") return fail("classes.student_not_eligible");
  return null;
}

async function tenantTimeZone(tx: Tx, tenantId: string): Promise<string> {
  const [row] = await tx.select({ tz: tenant.timeZone }).from(tenant).where(eq(tenant.id, tenantId));
  return row?.tz ?? "Asia/Ho_Chi_Minh";
}

const classColumns = {
  id: schoolClass.id,
  branchId: schoolClass.branchId,
  courseId: schoolClass.courseId,
  status: schoolClass.status,
  startDate: schoolClass.startDate,
  plannedEndDate: schoolClass.plannedEndDate,
  maxStudents: schoolClass.maxStudents,
  roomId: schoolClass.roomId,
};

/**
 * The roster tab (AC5, AC7) of a class the caller already read through getClassDetail (which
 * answered 404 for a class they may not see). HR: null (no student names, roles.md).
 */
export async function getClassRoster(
  tx: Tx,
  ctx: PermissionContext,
  cls: { id: string; branchId: string; startDate: string; plannedEndDate: string | null },
  now: Date = new Date(),
): Promise<ClassRoster | null> {
  authorize(ctx, "read", "classes", cls.branchId, entity(cls.id));
  if (ctx.role === "hr") return null;
  const namesOnly = ctx.role === "teacher";
  const today = todayIn(await tenantTimeZone(tx, ctx.tenantId), now);
  // Definer: student-records roles and a teacher of the class; filtered by the tenant and
  // branch policies. p_on NULL = not left by today, future joiners included.
  const rows = (await tx.execute(sql`select class_enrolment_id::text as id, student_id::text as "studentId",
      student_code as "studentCode", full_name as "fullName", joined_on::text as "joinedOn", left_on::text as "leftOn", tag
    from app_class_roster(${cls.id}::uuid, null)`)) as unknown as RosterMember[];
  const current = rows.map((r) => (namesOnly ? { ...r, joinedOn: null, leftOn: null } : r));
  let past: RosterMember[] = [];
  if (!namesOnly) {
    past = await tx
      .select({
        id: classEnrolment.id,
        studentId: classEnrolment.studentId,
        studentCode: student.studentCode,
        fullName: student.fullName,
        joinedOn: classEnrolment.joinedOn,
        leftOn: classEnrolment.leftOn,
        tag: classEnrolment.tag,
      })
      .from(classEnrolment)
      .innerJoin(student, and(eq(student.tenantId, classEnrolment.tenantId), eq(student.id, classEnrolment.studentId)))
      .where(and(eq(classEnrolment.tenantId, ctx.tenantId), eq(classEnrolment.classId, cls.id), lt(classEnrolment.leftOn, today)))
      .orderBy(asc(student.fullName), asc(student.studentCode));
  }
  const bounds = joinedDateBounds({ today, startDate: cls.startDate, plannedEndDate: cls.plannedEndDate, role: ctx.role });
  if (!namesOnly) {
    const notes = await moveNotes(tx, ctx.tenantId, cls.id);
    for (const m of [...current, ...past]) {
      m.movedFrom = notes.from.get(m.id) ?? null;
      m.movedTo = notes.to.get(m.id) ?? null;
    }
  }
  return {
    current,
    past,
    canEdit: can(ctx, "write", "classes", cls.branchId),
    namesOnly,
    defaultJoinedOn: defaultJoinDate(today, cls.startDate),
    joinedOnMin: bounds.min,
    joinedOnMax: bounds.max,
    canOverride: canOverrideMaximum(ctx.role),
  };
}

/**
 * The move notes of a class's places (#144): where each place came from, and where it went. One
 * query over the unique index on moved_from_id (both directions), under the caller's row security.
 */
async function moveNotes(tx: Tx, tenantId: string, classId: string): Promise<{ from: Map<string, MoveNote>; to: Map<string, MoveNote> }> {
  const rows = (await tx.execute(sql`
    select 'from' as dir, ce.id::text as id, oc.id::text as class_id, oc.code as class_code, oc.name as class_name, ce.joined_on::text as day
      from class_enrolment ce
      join class_enrolment o on o.tenant_id = ce.tenant_id and o.id = ce.moved_from_id
      join class oc on oc.tenant_id = o.tenant_id and oc.id = o.class_id
     where ce.tenant_id = ${tenantId} and ce.class_id = ${classId}::uuid and ce.moved_from_id is not null
    union all
    select 'to', o.id::text, nc.id::text, nc.code, nc.name, n.joined_on::text
      from class_enrolment o
      join class_enrolment n on n.tenant_id = o.tenant_id and n.moved_from_id = o.id
      join class nc on nc.tenant_id = n.tenant_id and nc.id = n.class_id
     where o.tenant_id = ${tenantId} and o.class_id = ${classId}::uuid
  `)) as unknown as { dir: "from" | "to"; id: string; class_id: string; class_code: string; class_name: string; day: string }[];
  const out = { from: new Map<string, MoveNote>(), to: new Map<string, MoveNote>() };
  for (const r of rows) out[r.dir].set(r.id, { classId: r.class_id, classCode: r.class_code, className: r.class_name, date: r.day });
  return out;
}

const searchSchema = z.strictObject({
  classId: z.uuid(),
  q: z
    .string()
    .max(100)
    .optional()
    .transform((s) => (s ?? "").normalize("NFC").trim().replace(/\s+/g, " ")),
});


/** Roster rows that keep an enrolment from another placement: this class at all, or any class not left by `day`. */
const placedCondition = (tenantId: string, classId: string, day: string): SQL =>
  sql`exists (select 1 from class_enrolment ce where ce.tenant_id = ${tenantId} and ce.enrolment_id = ${enrolment.id}
    and (ce.class_id = ${classId} or ce.left_on is null or ce.left_on >= ${day}::date))`;

/** A planner's class (locked when `lock`), or a refusal: 403 for a role that cannot plan, 404 for a class they cannot see. */
export async function plannersClass(tx: Tx, ctx: PermissionContext, classId: string, lock: boolean) {
  authorize(ctx, "write", "classes", null, entity(classId));
  const q = tx
    .select(classColumns)
    .from(schoolClass)
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, classId)));
  const [cls] = lock ? await q.for("update") : await q;
  if (!cls) return null;
  authorize(ctx, "write", "classes", cls.branchId, entity(cls.id));
  return cls;
}

/** AC1: students the add dialog offers for a class (at most MAX_CANDIDATES, by name). */
export async function listRosterCandidates(
  tx: Tx,
  ctx: PermissionContext,
  raw: unknown,
  now: Date = new Date(),
): Promise<Result<{ candidates: RosterCandidate[]; more: boolean }>> {
  authorize(ctx, "write", "classes", null, entity());
  const parsed = searchSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const cls = await plannersClass(tx, ctx, parsed.data.classId, false);
  if (!cls) return fail("not_found");
  const today = todayIn(await tenantTimeZone(tx, ctx.tenantId), now);
  const q = parsed.data.q;
  const like = `%${escapeLike(q)}%`;
  const rows = await tx
    .select({ enrolmentId: enrolment.id, studentCode: student.studentCode, fullName: student.fullName })
    .from(enrolment)
    .innerJoin(student, and(eq(student.tenantId, enrolment.tenantId), eq(student.id, enrolment.studentId)))
    .where(
      and(
        eq(enrolment.tenantId, ctx.tenantId),
        eq(enrolment.branchId, cls.branchId),
        eq(enrolment.courseId, cls.courseId),
        eq(enrolment.status, "active"),
        sql`not ${placedCondition(ctx.tenantId, cls.id, today)}`,
        q
          ? sql`(app_fold_text(${student.fullName}) like app_fold_text(${like}) or lower(${student.studentCode}) like lower(${like}))`
          : undefined,
      ),
    )
    .orderBy(asc(student.fullName), asc(student.studentCode), asc(enrolment.id))
    .limit(MAX_CANDIDATES + 1);
  return ok({ candidates: rows.slice(0, MAX_CANDIDATES), more: rows.length > MAX_CANDIDATES });
}

/**
 * The student clash check of an add (#604): the class's live sessions from the joined date (first
 * 400) against the students' other classes. No classId: the check would also read the class's own
 * roster, whose clashes are not this add's. Null when the class has no session to check (no
 * timetable yet, or none from that date).
 */
async function rosterClashProposal(
  tx: Tx,
  ctx: PermissionContext,
  cls: { id: string; branchId: string; maxStudents: number },
  studentIds: string[],
  joinedOn: string,
): Promise<Proposal> {
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const sessions = await tx
    .select({
      id: classSession.id,
      startsAt: classSession.startsAt,
      endsAt: classSession.endsAt,
      teacherId: classSession.teacherId,
      substituteTeacherId: classSession.substituteTeacherId,
      roomId: classSession.roomId,
    })
    .from(classSession)
    .where(
      and(
        eq(classSession.tenantId, ctx.tenantId),
        eq(classSession.classId, cls.id),
        ne(classSession.status, "cancelled"),
        sql`(${classSession.startsAt} at time zone ${timeZone})::date >= ${joinedOn}::date`,
      ),
    )
    .orderBy(asc(classSession.startsAt), asc(classSession.sequenceNo))
    .limit(MAX_PROPOSED_SESSIONS);
  if (sessions.length === 0) return null;
  const draft: ClashDraft = {
    branchId: cls.branchId,
    sessions: sessions.map((s) => ({ key: s.id, startsAt: s.startsAt, endsAt: s.endsAt, teacherId: s.substituteTeacherId ?? s.teacherId, roomId: s.roomId })),
    maxStudents: cls.maxStudents,
    studentIds: [...new Set(studentIds)],
    kinds: ["student"],
    // A lead's one-day trial place in this same class is not a clash with it (as bookTrial does).
    excludeSessionIds: sessions.map((x) => x.id),
  };
  return { draft, plannedEndDate: null };
}

const previewSchema = z.strictObject({
  classId: z.uuid(),
  enrolmentIds: z.array(z.uuid()).min(1).max(MAX_STUDENTS_PER_ADD),
  joinedOn: z.iso.date(),
});

export type RosterClashPreview = ClashReport & { sessionCount: number; timeZone: string };

/**
 * What adding would find (#604), nothing written: the clashes of the chosen students with their
 * other classes. Same refusals as the add for a class or enrolment the user cannot see (`not_found`).
 */
export async function previewRosterClashes(tx: Tx, ctx: PermissionContext, raw: unknown): Promise<Result<RosterClashPreview>> {
  authorize(ctx, "write", "classes", null, entity());
  const parsed = previewSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const input = parsed.data;
  const cls = await plannersClass(tx, ctx, input.classId, false);
  if (!cls) return fail("not_found");
  const ids = [...new Set(input.enrolmentIds.map((x) => x.toLowerCase()))];
  const found = await tx
    .select({ branchId: enrolment.branchId, studentId: enrolment.studentId })
    .from(enrolment)
    .where(and(eq(enrolment.tenantId, ctx.tenantId), inArray(enrolment.id, ids)));
  if (found.length !== ids.length) return fail("not_found");
  if (found.some((e) => e.branchId !== cls.branchId)) return fail("classes.student_other_branch");
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const proposal = await rosterClashProposal(tx, ctx, cls, found.map((e) => e.studentId), input.joinedOn);
  if (!proposal) {
    const s = await getTenantSettings(tx, ["schedule.travel_buffer_minutes", "schedule.clash_override_roles"]);
    return ok({
      clashes: [],
      blocked: false,
      needsOverride: false,
      canOverride: (s["schedule.clash_override_roles"] as readonly string[]).includes(ctx.role),
      travelBufferMinutes: s["schedule.travel_buffer_minutes"],
      sessionCount: 0,
      timeZone,
    });
  }
  return ok({ ...(await checkClashes(tx, ctx, proposal.draft)), sessionCount: proposal.draft.sessions.length, timeZone });
}

export const addStudentsSchema = z.strictObject({
  classId: z.uuid(),
  enrolmentIds: z
    .array(z.uuid())
    .min(1)
    .max(MAX_STUDENTS_PER_ADD)
    .refine((xs) => new Set(xs.map((x) => x.toLowerCase())).size === xs.length, "duplicate"),
  joinedOn: z.iso.date(),
  reasonCode: z.enum(OVERRIDE_REASON_CODES).nullish(),
  /** Why a student's clash with another class is passed (roles in `schedule.clash_override_roles` only). */
  clashOverride: z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish(),
});
export type AddStudentsInput = z.input<typeof addStudentsSchema>;

export type StudentsAdded = { added: number; overMaximum: boolean };

/** AC2, AC3, AC6: places students in a class. All or none. */
export async function addStudentsToClass(deps: RosterDeps, ctx: PermissionContext, raw: unknown): Promise<Result<StudentsAdded>> {
  authorize(ctx, "write", "classes", null, entity());
  const parsed = addStudentsSchema.safeParse(raw);
  if (!parsed.success) {
    const fields = Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0] ?? "form"), "validation.invalid" as const]));
    return fail("validation.invalid", { fields });
  }
  const input = parsed.data;
  const { tx } = deps;
  // Locks the class row: concurrent adds to this class wait here and then count our rows.
  const cls = await plannersClass(tx, ctx, input.classId, true);
  if (!cls) return fail("not_found");
  if (cls.status !== "planned" && cls.status !== "open") return fail("classes.class_closed");
  const today = todayIn(await tenantTimeZone(tx, ctx.tenantId), deps.now?.() ?? new Date());
  const bounds = joinedDateBounds({ today, startDate: cls.startDate, plannedEndDate: cls.plannedEndDate, role: ctx.role });
  const joinedProblem = joinedDateProblem(input.joinedOn, bounds, cls.startDate);
  if (joinedProblem) {
    return fail(joinedProblem.code, { fields: { joinedOn: joinedProblem.code }, meta: { date: joinedProblem.date } });
  }

  const ids = input.enrolmentIds.map((x) => x.toLowerCase());
  // RLS: enrolments of the user's branches only; another center's or branch's id is not found.
  const found = await tx
    .select({ id: enrolment.id, branchId: enrolment.branchId, courseId: enrolment.courseId, status: enrolment.status, studentId: enrolment.studentId })
    .from(enrolment)
    .where(and(eq(enrolment.tenantId, ctx.tenantId), inArray(enrolment.id, ids)));
  if (found.length !== ids.length) return fail("not_found");
  if (found.some((e) => e.branchId !== cls.branchId)) return fail("classes.student_other_branch");
  if (found.some((e) => e.courseId !== cls.courseId || e.status !== "active")) return fail("classes.student_not_eligible");
  const [placed] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(enrolment)
    .where(and(eq(enrolment.tenantId, ctx.tenantId), inArray(enrolment.id, ids), placedCondition(ctx.tenantId, cls.id, input.joinedOn)));
  if (placed.n > 0) return fail("classes.student_in_class");

  const [counted] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(classEnrolment)
    .where(
      and(
        eq(classEnrolment.tenantId, ctx.tenantId),
        eq(classEnrolment.classId, cls.id),
        or(isNull(classEnrolment.leftOn), gte(classEnrolment.leftOn, input.joinedOn)),
      ),
    );
  const [roomRow] = cls.roomId
    ? await tx
        .select({ capacity: room.capacity })
        .from(room)
        .where(and(eq(room.tenantId, ctx.tenantId), eq(room.id, cls.roomId)))
    : [];
  const roomCapacity = roomRow?.capacity ?? null;
  const reasonCode: OverrideReasonCode | null = input.reasonCode ?? null;
  const decision = capacityDecision({
    current: counted.n,
    adding: ids.length,
    maxStudents: cls.maxStudents,
    roomCapacity,
    role: ctx.role,
    hasReason: reasonCode !== null,
  });
  if (!decision.ok) {
    return fail(decision.code, {
      meta: { count: counted.n, max: cls.maxStudents, limit: rosterLimit(cls.maxStudents, roomCapacity), room: roomCapacity ?? cls.maxStudents },
    });
  }

  // #604: the students' other classes at the times of this class's sessions from the joined date.
  const proposal = await rosterClashProposal(tx, ctx, cls, found.map((e) => e.studentId), input.joinedOn);
  const gate = await gateClashes(tx, ctx, proposal, input.clashOverride);
  if (gate.failure) return gate.failure;

  // enrolment_id is NULL only on trial places (0086); the regular places added here always have one.
  let inserted: { id: string; enrolmentId: string | null; studentId: string }[];
  try {
    inserted = await tx.transaction((sp) =>
      sp
        .insert(classEnrolment)
        .values(
          found.map((e) => ({
            tenantId: ctx.tenantId,
            branchId: cls.branchId,
            classId: cls.id,
            enrolmentId: e.id,
            studentId: e.studentId,
            joinedOn: input.joinedOn,
          })),
        )
        .returning({ id: classEnrolment.id, enrolmentId: classEnrolment.enrolmentId, studentId: classEnrolment.studentId }),
    );
  } catch (e) {
    const known = rosterGuardFailure(e);
    if (known) return known;
    throw e;
  }
  for (const row of inserted) {
    await writeAudit(tx, {
      action: "class.student_added",
      entityType: "class_enrolment",
      entityId: row.id,
      branchId: cls.branchId,
      metadata: {
        classId: cls.id,
        enrolmentId: row.enrolmentId,
        studentId: row.studentId,
        joinedOn: input.joinedOn,
        overMaximum: decision.overMaximum,
        ...(decision.overMaximum && reasonCode ? { reasonCode } : {}),
      },
      request: deps.request,
    });
  }
  await auditClashOverride(tx, gate, { id: cls.id, branchId: cls.branchId }, "roster_added", deps.request);
  // #145: a student waiting for this class is placed now (same transaction; lock order: roster rows, then entries).
  await markWaitingPlaced(tx, ctx, {
    classId: cls.id,
    placed: inserted.map((r) => ({ studentId: r.studentId, classEnrolmentId: r.id })),
    request: deps.request,
  });
  return ok({ added: inserted.length, overMaximum: decision.overMaximum });
}

export const removeStudentSchema = z.strictObject({
  classId: z.uuid(),
  classEnrolmentId: z.uuid(),
  leftOn: z.iso.date(),
});
export type RemoveStudentInput = z.input<typeof removeStudentSchema>;

/** AC4: takes a student off the roster after `leftOn` (their last day). Attendance is kept. */
export async function removeStudentFromClass(deps: RosterDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ leftOn: string }>> {
  authorize(ctx, "write", "classes", null, entity());
  const parsed = removeStudentSchema.safeParse(raw);
  if (!parsed.success) {
    const fields = Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0] ?? "form"), "validation.invalid" as const]));
    return fail("validation.invalid", { fields });
  }
  const input = parsed.data;
  const { tx } = deps;
  // Locks the class row, as an add does: a remove and an add of this class run one at a time.
  const cls = await plannersClass(tx, ctx, input.classId, true);
  if (!cls) return fail("not_found");
  const [row] = await tx
    .select({
      id: classEnrolment.id,
      enrolmentId: classEnrolment.enrolmentId,
      studentId: classEnrolment.studentId,
      joinedOn: classEnrolment.joinedOn,
      leftOn: classEnrolment.leftOn,
    })
    .from(classEnrolment)
    .where(and(eq(classEnrolment.tenantId, ctx.tenantId), eq(classEnrolment.classId, cls.id), eq(classEnrolment.id, input.classEnrolmentId.toLowerCase())))
    .for("update");
  if (!row) return fail("not_found");
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const today = todayIn(timeZone, deps.now?.() ?? new Date());
  if (row.leftOn !== null && row.leftOn < today) return fail("classes.student_already_left");

  // The last local day this roster row has attendance on (kept; the left date may not cut it off).
  const [last] = (await tx.execute(sql`select max((s.starts_at at time zone ${timeZone})::date)::text as day
    from attendance a join class_session s on s.tenant_id = a.tenant_id and s.id = a.class_session_id
    where a.tenant_id = ${ctx.tenantId} and a.class_enrolment_id = ${row.id}`)) as unknown as { day: string | null }[];
  const problem = leftDateProblem(input.leftOn, row.joinedOn, last?.day ?? null, row.leftOn);
  if (problem) {
    const date = problem === "classes.left_after_current" ? row.leftOn! : problem === "classes.left_before_joined" ? row.joinedOn : last!.day!;
    return fail(problem, { fields: { leftOn: problem as ErrorCode }, meta: { date } });
  }

  try {
    await tx.transaction((sp) =>
      sp
        .update(classEnrolment)
        .set({ leftOn: input.leftOn, version: sql`${classEnrolment.version} + 1` })
        .where(and(eq(classEnrolment.tenantId, ctx.tenantId), eq(classEnrolment.id, row.id))),
    );
  } catch (e) {
    const known = rosterGuardFailure(e);
    if (known) return known;
    throw e;
  }
  await writeAudit(tx, {
    action: "class.student_removed",
    entityType: "class_enrolment",
    entityId: row.id,
    branchId: cls.branchId,
    metadata: { classId: cls.id, enrolmentId: row.enrolmentId, studentId: row.studentId, leftOn: input.leftOn },
    request: deps.request,
  });
  return ok({ leftOn: input.leftOn });
}

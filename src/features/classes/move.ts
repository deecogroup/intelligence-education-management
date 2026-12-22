// Moving a student to another class of the same course (issue #144, defaults rows 24, 41, 89 and
// 255-259). Contract: docs/specs/architecture.md section 4 "Migrated: moving a student to another
// class (#144)".
// - Who: the `classes` write permission (owner, branch manager, sales of the class's branch); HR,
//   accountant and teacher are refused (403) before anything is read; a class or place the user
//   cannot see is `not_found`.
// - What: the old regular place gets `left_on` = the day before `movedOn`; a new regular place in
//   the target class starts on `movedOn` and names the old one (`moved_from_id`). One transaction.
// - Checks (the preview runs the same code and writes nothing): same branch and course, target
//   planned or open, the enrolment active and without a place in the target, move date within the
//   bounds of ./move-rules.ts, capacity as the roster add (#39), the student's own clashes (#100)
//   on the target's sessions from `movedOn` (the old class's sessions from then on do not count),
//   and the lessons skipped or repeated, which must be ticked before the save.
// - Lock order as the roster add and remove (#39): both class rows FOR UPDATE in ascending id
//   order, then the old place, then reads, then the writes in savepoints, then the audit entries.
import { and, asc, eq, gte, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { classEnrolment, classPattern, classSession, enrolment, room, schoolClass, syllabusLesson, teacher, type ClassStatus, type Tx } from "@/db";
import { checkClashes } from "@/features/clashes/service";
import { MAX_PROPOSED_SESSIONS, type ClashDraft, type ClashReport, type ProposedSession } from "@/features/clashes/types";
import { CLASH_OVERRIDE_REASON_CODES, OVERRIDE_REASON_CODES, writeAudit, type OverrideReasonCode } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings";
import { messagesConsentGranted } from "@/features/students/consent";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import { messageTypeEnabled } from "@/lib/messaging/type-enabled";
import { markWaitingPlaced } from "@/features/waiting-list/service";
import { defaultMovedOn, lastDayInOld, lessonGap as computeLessonGap, moveDateBounds, moveDateProblem, type LessonGap, type LessonRef, type MoveDateInput } from "./move-rules";
import { entity, plannersClass, rosterGuardFailure, type RosterDeps } from "./roster";
import { capacityDecision } from "./roster-rules";
import { auditClashOverride, fieldErrors, gateClashes, pgError, tenantTimeZone, type Proposal } from "./service";

export type { LessonGap, LessonRef } from "./move-rules";

export const moveStudentSchema = z.strictObject({
  /** The class the student is in now. */
  classId: z.uuid(),
  /** Their regular place in it (make-up and trial places: not found). */
  classEnrolmentId: z.uuid(),
  toClassId: z.uuid(),
  /** First day in the new class (tenant local date). */
  movedOn: z.iso.date(),
  lessonGapConfirmed: z.boolean().default(false),
  /** Past the class maximum (owner, branch manager; defaults row 24). */
  reasonCode: z.enum(OVERRIDE_REASON_CODES).nullish(),
  clashOverride: z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish(),
  /** The dialog's tick box "Gửi tin báo cho phụ huynh" (#378). */
  notifyFamily: z.boolean().default(true),
});
export type MoveStudentInput = z.input<typeof moveStudentSchema>;

const targetsSchema = z.strictObject({ classId: z.uuid(), classEnrolmentId: z.uuid() });

export type MoveTarget = {
  classId: string;
  code: string;
  name: string;
  status: ClassStatus;
  /** Language-neutral: `1,3 18:00-19:30; 6 09:00-10:30` (ISO weekdays, local times); the screen formats `slots`. */
  patternSummary: string;
  slots: { weekday: number; startTime: string; endTime: string }[];
  teacherName: string | null;
  roomName: string | null;
  /** Places taken on `countedOn` and later (left date empty or not before it): the same count the preview gives for that date. */
  count: number;
  /** The move date the count is for: the one offered first (`defaultMovedOn`). */
  countedOn: string;
  maxStudents: number;
  roomCapacity: number | null;
  startDate: string;
  /** The move dates this user may choose for this class, and the one offered first. */
  movedOnMin: string;
  movedOnMax: string;
  defaultMovedOn: string;
};

export type MovePreview = {
  movedOn: string;
  lastDayInOld: string;
  firstSession: { id: string; startsAt: string } | null;
  lessonGap: LessonGap;
  capacity: { count: number; maxStudents: number; roomCapacity: number | null; overMaximum: boolean; blockedBy: "room" | "class" | null };
  clashes: ClashReport;
  /** Sessions of the new class from the move date that were checked (at most 400), and the tenant's zone for the times shown. */
  sessionCount: number;
  timeZone: string;
  /** #378: the tick box is offered when `enabled`; `consent: false` means the family would not get the message. */
  familyMessage: { enabled: boolean; consent: boolean };
};

export type ClassChangeMessageOutcome = "queued" | "not_sent" | "disabled" | "no_consent" | "no_session";

export type StudentMoved = { classEnrolmentId: string; movedOn: string; overMaximum: boolean; lessonGap: number | null; message: ClassChangeMessageOutcome };

const toHhMm = (t: string) => t.slice(0, 5);

/** The database's refusals of the move write, as this module's codes (others rethrow). */
function moveGuardFailure(e: unknown): Result<never> | null {
  const c = pgError(e);
  // Someone changed or moved the old place between our read and the write.
  if (c.code === "23514" && c.constraint_name === "class_enrolment_move_check") return fail("conflict.stale");
  // A place is moved out of at most once.
  if (c.code === "23505" && c.constraint_name === "class_enrolment_tenant_moved_from_key") return fail("classes.student_already_left");
  return rosterGuardFailure(e);
}

type ClassRow = NonNullable<Awaited<ReturnType<typeof plannersClass>>>;
type Place = { id: string; enrolmentId: string; studentId: string; joinedOn: string; leftOn: string | null };

/** Class rows as `plannersClass` reads them, in ascending id order (the lock order); `not_found` when one is hidden. */
async function loadBothClasses(tx: Tx, ctx: PermissionContext, fromId: string, toId: string, lock: boolean): Promise<Result<{ from: ClassRow; to: ClassRow }>> {
  const loaded = new Map<string, ClassRow | null>();
  for (const id of [fromId, toId].sort()) loaded.set(id, await plannersClass(tx, ctx, id, lock));
  const from = loaded.get(fromId);
  const to = loaded.get(toId);
  if (!from || !to) return fail("not_found");
  return ok({ from, to });
}

/** The regular place to move, locked when `lock`. Other kinds of place and places of other classes are not found. */
async function loadPlace(tx: Tx, ctx: PermissionContext, classId: string, placeId: string, lock: boolean): Promise<Place | null> {
  const q = tx
    .select({
      id: classEnrolment.id,
      enrolmentId: classEnrolment.enrolmentId,
      studentId: classEnrolment.studentId,
      joinedOn: classEnrolment.joinedOn,
      leftOn: classEnrolment.leftOn,
    })
    .from(classEnrolment)
    .where(
      and(
        eq(classEnrolment.tenantId, ctx.tenantId),
        eq(classEnrolment.classId, classId),
        eq(classEnrolment.id, placeId),
        eq(classEnrolment.tag, "regular"),
      ),
    );
  const [row] = lock ? await q.for("update") : await q;
  if (!row || row.enrolmentId === null) return null;
  return { ...row, enrolmentId: row.enrolmentId };
}

/** The last local day the old place has attendance on (kept: the move date is after it). */
async function lastAttendedDay(tx: Tx, ctx: PermissionContext, placeId: string, timeZone: string): Promise<string | null> {
  const [last] = (await tx.execute(sql`select max((s.starts_at at time zone ${timeZone})::date)::text as day
    from attendance a join class_session s on s.tenant_id = a.tenant_id and s.id = a.class_session_id
    where a.tenant_id = ${ctx.tenantId} and a.class_enrolment_id = ${placeId}`)) as unknown as { day: string | null }[];
  return last?.day ?? null;
}

const localDate = (tz: string) => sql`(${classSession.startsAt} at time zone ${tz})::date`;

// -------------------------------------------------------------------------------------------
// Targets

/**
 * The classes the dialog offers for moving one place: same branch and course, planned or open, not
 * the current class, and without a place of this enrolment (the #39 key allows one per class, ever).
 */
export async function listMoveTargets(
  tx: Tx,
  ctx: PermissionContext,
  raw: unknown,
  now: Date = new Date(),
): Promise<Result<{ targets: MoveTarget[]; defaultMovedOn: string; movedOnMin: string; movedOnMax: string }>> {
  authorize(ctx, "write", "classes", null, entity());
  const parsed = targetsSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const classId = parsed.data.classId.toLowerCase();
  const from = await plannersClass(tx, ctx, classId, false);
  if (!from) return fail("not_found");
  const place = await loadPlace(tx, ctx, from.id, parsed.data.classEnrolmentId.toLowerCase(), false);
  if (!place) return fail("not_found");
  if (from.status !== "planned" && from.status !== "open") return fail("classes.class_closed");
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const today = todayIn(timeZone, now);
  const lastAttendedOn = await lastAttendedDay(tx, ctx, place.id, timeZone);

  const rows = await tx
    .select({
      id: schoolClass.id,
      code: schoolClass.code,
      name: schoolClass.name,
      status: schoolClass.status,
      startDate: schoolClass.startDate,
      plannedEndDate: schoolClass.plannedEndDate,
      maxStudents: schoolClass.maxStudents,
      teacherName: teacher.fullName,
      roomName: room.name,
      roomCapacity: room.capacity,
    })
    .from(schoolClass)
    .leftJoin(teacher, and(eq(teacher.tenantId, schoolClass.tenantId), eq(teacher.id, schoolClass.teacherId)))
    .leftJoin(room, and(eq(room.tenantId, schoolClass.tenantId), eq(room.id, schoolClass.roomId)))
    .where(
      and(
        eq(schoolClass.tenantId, ctx.tenantId),
        eq(schoolClass.branchId, from.branchId),
        eq(schoolClass.courseId, from.courseId),
        ne(schoolClass.id, from.id),
        sql`${schoolClass.status} in ('planned', 'open')`,
        sql`not exists (select 1 from ${classEnrolment} p where p.tenant_id = ${schoolClass.tenantId} and p.class_id = ${schoolClass.id} and p.enrolment_id = ${place.enrolmentId}::uuid)`,
      ),
    )
    .orderBy(asc(schoolClass.code), asc(schoolClass.id));
  const patterns =
    rows.length === 0
      ? []
      : await tx
          .select({ classId: classPattern.classId, weekday: classPattern.weekday, startTime: classPattern.startTime, endTime: classPattern.endTime })
          .from(classPattern)
          .where(and(eq(classPattern.tenantId, ctx.tenantId), sql`${classPattern.classId} in (${sql.join(rows.map((r) => sql`${r.id}::uuid`), sql`, `)})`))
          .orderBy(asc(classPattern.weekday), asc(classPattern.startTime));

  const input = (r: (typeof rows)[number]): MoveDateInput => ({
    today,
    startDate: r.startDate,
    plannedEndDate: r.plannedEndDate,
    role: ctx.role,
    oldJoinedOn: place.joinedOn,
    lastAttendedOn,
  });
  // #380: places are counted on the move date the dialog offers first for that class (the preview counts on the date
  // chosen, so the two agree until the user picks another date), not on today.
  const countOn = new Map(rows.map((r) => [r.id, defaultMovedOn(input(r))]));
  const counts =
    rows.length === 0
      ? []
      : ((await tx.execute(sql`
          select ce.class_id::text as class_id, count(*)::int as n
            from ${classEnrolment} ce
            join (values ${sql.join(rows.map((r) => sql`(${r.id}::uuid, ${countOn.get(r.id)!}::date)`), sql`, `)}) as v(class_id, on_date) on v.class_id = ce.class_id
           where ce.tenant_id = ${ctx.tenantId}::uuid and (ce.left_on is null or ce.left_on >= v.on_date)
           group by ce.class_id`)) as unknown as { class_id: string; n: number }[]);
  const countOf = new Map(counts.map((c) => [c.class_id, c.n]));
  const targets: MoveTarget[] = rows.map((r) => {
    const slots = patterns.filter((p) => p.classId === r.id).map((p) => ({ weekday: p.weekday, startTime: toHhMm(p.startTime), endTime: toHhMm(p.endTime) }));
    const bounds = moveDateBounds(input(r));
    return {
      classId: r.id,
      code: r.code,
      name: r.name,
      status: r.status,
      patternSummary: slots.map((s) => `${s.weekday} ${s.startTime}-${s.endTime}`).join("; "),
      slots,
      teacherName: r.teacherName,
      roomName: r.roomName,
      count: countOf.get(r.id) ?? 0,
      countedOn: countOn.get(r.id)!,
      maxStudents: r.maxStudents,
      roomCapacity: r.roomCapacity,
      startDate: r.startDate,
      movedOnMin: bounds.min,
      movedOnMax: bounds.max,
      defaultMovedOn: defaultMovedOn(input(r)),
    };
  });
  // The class-independent bounds: the old place's own limits (and today for sales).
  const own = moveDateBounds({ today, startDate: "0001-01-01", plannedEndDate: "9999-12-31", role: ctx.role, oldJoinedOn: place.joinedOn, lastAttendedOn });
  return ok({
    targets,
    defaultMovedOn: [today, own.min].sort().at(-1)!,
    movedOnMin: own.min,
    movedOnMax: targets.map((t) => t.movedOnMax).sort().at(-1) ?? own.max,
  });
}

// -------------------------------------------------------------------------------------------
// Preview and save share one resolution

type Resolved = {
  from: ClassRow;
  to: ClassRow;
  place: Place;
  input: z.output<typeof moveStudentSchema>;
  timeZone: string;
  movedOn: string;
  firstSession: { id: string; startsAt: string } | null;
  gap: LessonGap;
  capacity: { count: number; roomCapacity: number | null };
  proposal: Proposal;
  sessions: ProposedSession[];
  excludeSessionIds: string[];
};

async function resolveMove(tx: Tx, ctx: PermissionContext, raw: unknown, lock: boolean, now: Date): Promise<Result<Resolved>> {
  authorize(ctx, "write", "classes", null, entity());
  const parsed = moveStudentSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = { ...parsed.data, classId: parsed.data.classId.toLowerCase(), toClassId: parsed.data.toClassId.toLowerCase(), classEnrolmentId: parsed.data.classEnrolmentId.toLowerCase() };
  if (input.classId === input.toClassId) return fail("classes.move_same_class");

  // Both class rows, ascending id (the lock order of the roster add and remove), then the place.
  const classes = await loadBothClasses(tx, ctx, input.classId, input.toClassId, lock);
  if (!classes.ok) return classes;
  const { from, to } = classes.data;
  const place = await loadPlace(tx, ctx, from.id, input.classEnrolmentId, lock);
  if (!place) return fail("not_found");
  // #380: a student is moved out of a planned or open class only (removing from the class stays allowed in any status).
  if (from.status !== "planned" && from.status !== "open") return fail("classes.class_closed");
  if (to.branchId !== from.branchId || to.courseId !== from.courseId) return fail("classes.move_other_course");
  if (to.status !== "planned" && to.status !== "open") return fail("classes.class_closed");

  // RLS: an enrolment of a branch the user does not have is not found. The database checks it again (course guard).
  const [enrol] = await tx
    .select({ status: enrolment.status })
    .from(enrolment)
    .where(and(eq(enrolment.tenantId, ctx.tenantId), eq(enrolment.id, place.enrolmentId)));
  if (!enrol) return fail("not_found");
  if (enrol.status !== "active") return fail("classes.student_not_eligible");
  // One place per class and enrolment, ever (#39); and a place is moved out of at most once.
  const [placed] = await tx
    .select({
      inTarget: sql<number>`count(*) filter (where ${classEnrolment.classId} = ${to.id}::uuid and ${classEnrolment.enrolmentId} = ${place.enrolmentId}::uuid)::int`,
      movedOut: sql<number>`count(*) filter (where ${classEnrolment.movedFromId} = ${place.id}::uuid)::int`,
    })
    .from(classEnrolment)
    .where(
      and(
        eq(classEnrolment.tenantId, ctx.tenantId),
        or(and(eq(classEnrolment.classId, to.id), eq(classEnrolment.enrolmentId, place.enrolmentId)), eq(classEnrolment.movedFromId, place.id)),
      ),
    );
  if (placed.movedOut > 0) return fail("classes.student_already_left");
  if (placed.inTarget > 0) return fail("classes.student_in_class");

  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const today = todayIn(timeZone, now);
  if (place.leftOn !== null && place.leftOn < lastDayInOld(input.movedOn)) return fail("classes.student_already_left");
  const lastAttendedOn = await lastAttendedDay(tx, ctx, place.id, timeZone);
  const dateInput: MoveDateInput = { today, startDate: to.startDate, plannedEndDate: to.plannedEndDate, role: ctx.role, oldJoinedOn: place.joinedOn, lastAttendedOn };
  const problem = moveDateProblem(input.movedOn, dateInput);
  if (problem) return fail(problem.code as ErrorCode, { fields: { movedOn: problem.code }, meta: { date: problem.date } });
  const movedOn = input.movedOn;

  const [counted] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(classEnrolment)
    .where(and(eq(classEnrolment.tenantId, ctx.tenantId), eq(classEnrolment.classId, to.id), or(sql`${classEnrolment.leftOn} is null`, gte(classEnrolment.leftOn, movedOn))));
  const [roomRow] = to.roomId ? await tx.select({ capacity: room.capacity }).from(room).where(and(eq(room.tenantId, ctx.tenantId), eq(room.id, to.roomId))) : [];

  // The target's live sessions from the move date (first 400), and the old class's sessions from then on (the student leaves them).
  const targetSessions = await tx
    .select({
      id: classSession.id,
      startsAt: classSession.startsAt,
      endsAt: classSession.endsAt,
      teacherId: classSession.teacherId,
      substituteTeacherId: classSession.substituteTeacherId,
      roomId: classSession.roomId,
      lessonNo: syllabusLesson.sequenceNo,
    })
    .from(classSession)
    .leftJoin(syllabusLesson, and(eq(syllabusLesson.tenantId, classSession.tenantId), eq(syllabusLesson.id, classSession.syllabusLessonId)))
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.classId, to.id), ne(classSession.status, "cancelled"), sql`${localDate(timeZone)} >= ${movedOn}::date`))
    .orderBy(asc(classSession.startsAt), asc(classSession.sequenceNo))
    .limit(MAX_PROPOSED_SESSIONS);
  // Only old sessions that can overlap a proposed one need excluding from the clash check: those
  // starting before the last proposed session ends; capped, and none when nothing is proposed.
  const proposedEnd = targetSessions.reduce<Date | null>((m, s) => (m === null || s.endsAt > m ? s.endsAt : m), null);
  const oldSessions = proposedEnd
    ? await tx
        .select({ id: classSession.id })
        .from(classSession)
        .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.classId, from.id), sql`${localDate(timeZone)} >= ${movedOn}::date`, lt(classSession.startsAt, proposedEnd)))
        .orderBy(asc(classSession.startsAt))
        .limit(MAX_PROPOSED_SESSIONS)
    : [];
  const [lastOld] = await tx
    .select({ lessonNo: syllabusLesson.sequenceNo })
    .from(classSession)
    .leftJoin(syllabusLesson, and(eq(syllabusLesson.tenantId, classSession.tenantId), eq(syllabusLesson.id, classSession.syllabusLessonId)))
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.classId, from.id), ne(classSession.status, "cancelled"), sql`${localDate(timeZone)} < ${movedOn}::date`))
    .orderBy(sql`${classSession.startsAt} desc`, sql`${classSession.sequenceNo} desc`)
    .limit(1);

  const first = targetSessions[0];
  const numbers = computeLessonGap(lastOld ? lastOld.lessonNo : undefined, first ? first.lessonNo : undefined, []);
  let lessons: LessonRef[] = [];
  if (numbers.offset !== null && numbers.offset !== 0 && first) {
    const last = lastOld?.lessonNo ?? 0;
    const lo = numbers.offset > 0 ? last + 1 : first.lessonNo!;
    const hi = numbers.offset > 0 ? first.lessonNo! - 1 : last;
    lessons = await tx
      .select({ sequenceNo: syllabusLesson.sequenceNo, title: syllabusLesson.title })
      .from(syllabusLesson)
      .where(and(eq(syllabusLesson.tenantId, ctx.tenantId), eq(syllabusLesson.courseId, from.courseId), sql`${syllabusLesson.sequenceNo} between ${lo} and ${hi}`))
      .orderBy(asc(syllabusLesson.sequenceNo))
      .limit(50);
  }
  const gap = computeLessonGap(lastOld ? lastOld.lessonNo : undefined, first ? first.lessonNo : undefined, lessons);

  const sessions: ProposedSession[] = targetSessions.map((s) => ({
    key: s.id,
    startsAt: s.startsAt,
    endsAt: s.endsAt,
    teacherId: s.substituteTeacherId ?? s.teacherId,
    roomId: s.roomId,
  }));
  const excludeSessionIds = oldSessions.map((s) => s.id);
  // No classId: the check would also read the target's current roster, whose own clashes are not
  // this move's. The student is passed in `studentIds` instead; kinds is the student check only.
  const draft: ClashDraft = { branchId: to.branchId, sessions, excludeSessionIds, maxStudents: to.maxStudents, studentIds: [place.studentId], kinds: ["student"] };
  return ok({
    from,
    to,
    place,
    input,
    timeZone,
    movedOn,
    firstSession: first ? { id: first.id, startsAt: first.startsAt.toISOString() } : null,
    gap,
    capacity: { count: counted.n, roomCapacity: roomRow?.capacity ?? null },
    proposal: sessions.length > 0 ? { draft, plannedEndDate: null } : null,
    sessions,
    excludeSessionIds,
  });
}

/** What the dialog shows before the save. Writes nothing. */
export async function previewStudentMove(tx: Tx, ctx: PermissionContext, raw: unknown, now: Date = new Date()): Promise<Result<MovePreview>> {
  const r = await resolveMove(tx, ctx, raw, false, now);
  if (!r.ok) return r;
  const { to, proposal, capacity } = r.data;
  let clashes: ClashReport;
  if (proposal) clashes = await checkClashes(tx, ctx, proposal.draft);
  else {
    const settings = await getTenantSettings(tx, ["schedule.travel_buffer_minutes", "schedule.clash_override_roles"]);
    clashes = {
      clashes: [],
      blocked: false,
      needsOverride: false,
      canOverride: (settings["schedule.clash_override_roles"] as readonly string[]).includes(ctx.role),
      travelBufferMinutes: settings["schedule.travel_buffer_minutes"],
    };
  }
  const decision = capacityDecision({ current: capacity.count, adding: 1, maxStudents: to.maxStudents, roomCapacity: capacity.roomCapacity, role: ctx.role, hasReason: true });
  const enabled = await classChangeMessageEnabled(tx, ctx);
  const consent = await messagesConsentGranted(tx, ctx, r.data.place.studentId);
  return ok({
    movedOn: r.data.movedOn,
    lastDayInOld: lastDayInOld(r.data.movedOn),
    firstSession: r.data.firstSession,
    lessonGap: r.data.gap,
    capacity: {
      count: capacity.count,
      maxStudents: to.maxStudents,
      roomCapacity: capacity.roomCapacity,
      overMaximum: decision.ok && decision.overMaximum,
      blockedBy: decision.ok ? null : decision.code === "classes.room_full" ? "room" : "class",
    },
    clashes,
    sessionCount: r.data.sessions.length,
    timeZone: r.data.timeZone,
    familyMessage: { enabled, consent },
  });
}

/** Moves the student: all or nothing, with the family message (#378) filed in the same transaction. */
export async function moveStudentToClass(deps: RosterDeps, ctx: PermissionContext, raw: unknown): Promise<Result<StudentMoved>> {
  const { tx } = deps;
  const r = await resolveMove(tx, ctx, raw, true, deps.now?.() ?? new Date());
  if (!r.ok) return r;
  const { from, to, place, input, movedOn, gap, capacity, proposal } = r.data;

  const reasonCode: OverrideReasonCode | null = input.reasonCode ?? null;
  const decision = capacityDecision({ current: capacity.count, adding: 1, maxStudents: to.maxStudents, roomCapacity: capacity.roomCapacity, role: ctx.role, hasReason: reasonCode !== null });
  if (!decision.ok) {
    return fail(decision.code, {
      meta: { count: capacity.count, max: to.maxStudents, limit: capacity.roomCapacity === null ? to.maxStudents : Math.min(to.maxStudents, capacity.roomCapacity), room: capacity.roomCapacity ?? to.maxStudents },
    });
  }
  const gate = await gateClashes(tx, ctx, proposal, input.clashOverride);
  if (gate.failure) return gate.failure;
  if (gap.offset !== null && gap.offset !== 0 && !input.lessonGapConfirmed) {
    return fail("classes.move_lesson_gap_unconfirmed", { details: { lessonGap: gap } });
  }

  let newId: string;
  try {
    newId = await tx.transaction(async (sp) => {
      await sp
        .update(classEnrolment)
        .set({ leftOn: lastDayInOld(movedOn), version: sql`${classEnrolment.version} + 1` })
        .where(and(eq(classEnrolment.tenantId, ctx.tenantId), eq(classEnrolment.id, place.id)));
      const [row] = await sp
        .insert(classEnrolment)
        .values({
          tenantId: ctx.tenantId,
          branchId: to.branchId,
          classId: to.id,
          enrolmentId: place.enrolmentId,
          studentId: place.studentId,
          joinedOn: movedOn,
          movedFromId: place.id,
        })
        .returning({ id: classEnrolment.id });
      return row.id;
    });
  } catch (e) {
    const known = moveGuardFailure(e);
    if (known) return known;
    throw e;
  }
  // #378: the message commits or rolls back with the move. Filed before the audit entry, which names the outcome.
  const message = await fileClassChangeMessage(deps, ctx, { newId, branchId: to.branchId, studentId: place.studentId, notifyFamily: input.notifyFamily });
  await writeAudit(tx, {
    action: "class.student_moved",
    entityType: "class_enrolment",
    entityId: newId,
    branchId: to.branchId,
    metadata: {
      fromClassId: from.id,
      toClassId: to.id,
      fromClassEnrolmentId: place.id,
      enrolmentId: place.enrolmentId,
      studentId: place.studentId,
      movedOn,
      lessonGap: gap.offset,
      overMaximum: decision.overMaximum,
      familyNotice: message,
      ...(decision.overMaximum && reasonCode ? { reasonCode } : {}),
    },
    request: deps.request,
  });
  await auditClashOverride(tx, gate, { id: to.id, branchId: to.branchId }, "student_moved", deps.request);
  // #145: the student waiting for the target class is placed now (after the roster rows: lock order).
  await markWaitingPlaced(tx, ctx, { classId: to.id, placed: [{ studentId: place.studentId, classEnrolmentId: newId }], request: deps.request });
  return ok({ classEnrolmentId: newId, movedOn, overMaximum: decision.overMaximum, lessonGap: gap.offset, message });
}

/** The center setting and the per-type setting (#447 item 2) must both be on. */
async function classChangeMessageEnabled(tx: Tx, ctx: PermissionContext): Promise<boolean> {
  const center = (await getTenantSettings(tx, ["messaging.class_change_enabled"]))["messaging.class_change_enabled"];
  return center && (await messageTypeEnabled(tx, ctx, "class_change"));
}

/** Files the class change message for the new place, or says why not (contract: architecture.md, issue #378). */
async function fileClassChangeMessage(
  deps: RosterDeps,
  ctx: PermissionContext,
  p: { newId: string; branchId: string; studentId: string; notifyFamily: boolean },
): Promise<ClassChangeMessageOutcome> {
  const { tx } = deps;
  const enabled = await classChangeMessageEnabled(tx, ctx);
  if (!enabled) return "disabled";
  if (!p.notifyFamily) return "not_sent";
  if (!(await messagesConsentGranted(tx, ctx, p.studentId))) return "no_consent";
  const at = deps.now?.() ?? new Date();
  const first = (await tx.execute(sql`select 1 as one from app_class_change_first_session(${p.newId}::uuid, ${at.toISOString()}::timestamptz) limit 1`)) as unknown as unknown[];
  if (first.length === 0) return "no_session";
  await enqueueMessage(
    tx,
    { ...ctx, branchIds: [...ctx.branchIds] },
    { type: "class_change", branchId: p.branchId, studentId: p.studentId, recipient: { kind: "student" }, relatedId: p.newId },
    deps.jobs,
  );
  return "queued";
}

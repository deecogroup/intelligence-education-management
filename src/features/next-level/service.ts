// Next-level class proposal near the end of a course (issue #146, defaults rows 290-295). Contract:
// docs/specs/architecture.md section 4 "Migrated: next-level proposal". Rules:
// - Computed on read: nothing is stored for a proposal. It is worked out from the class, its sessions,
//   the renewal rule of its course at its branch (a next course offered there) and the setting
//   `schedule.next_level_lead_days` (./rules.ts is the pure part).
// - Confirming (owner and branch manager) creates the next-level class (a #145 planned class, with
//   sessions when a teacher and room are given, else "schedule later"), puts the chosen students on its
//   waiting list marked offered, and opens their renewals early (and the renewal follow-up tasks)
//   through `app_renewal_open_next_level`. One transaction; an enrolment is never inserted here.
// - Owner, branch manager and sales read (`next_level`); accountant, HR and teacher are refused (403)
//   before anything is read; a class of another branch or center is `not_found`.
// - Lock order: current class row, successor class row, then the new class and its sessions, waiting
//   entries, the renewal sync lock, renewals and tasks (the same as the waiting list's).
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { classPattern, course, schoolClass, type ClassStatus, type RenewalDueReason, type RenewalStatus, type Tx, type WaitingListStatus } from "@/db";
import { slotProblems, toHhMm, MAX_SLOTS, sortSlots, type Slot } from "@/features/classes/pattern";
import {
  createClass,
  fieldErrors,
  pgError,
  references,
  sessionReadiness,
  slotSchema,
  tenantTimeZone,
  MAX_CLASS_SIZE,
  type ClassDeps,
} from "@/features/classes/service";
import { planClassSessions } from "@/features/classes/sessions";
import { checkClashes } from "@/features/clashes/service";
import { MAX_CLASH_STUDENTS, type Clash, type ClassClashPreview } from "@/features/clashes/types";
import { nextCourseRule, renewalsForEnrolments } from "@/features/renewals/next-level";
import { auditRenewalSync } from "@/features/renewals/sync";
import type { SyncedRenewal } from "@/features/renewals/types";
import { insertWaitingEntries } from "@/features/waiting-list/service";
import { CLASH_OVERRIDE_REASON_CODES, writeAudit } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, authorize, can, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings";
import {
  defaultTicked,
  availableFrom,
  lastSessionDate as latestDate,
  MAX_CODE_LENGTH,
  MAX_CONFIRM_STUDENTS,
  MAX_NAME_LENGTH,
  MAX_PREVIEW_STUDENTS,
  nextLevelState,
  proposedStartDate,
  suggestCode,
  suggestName,
} from "./rules";
import type {
  NextLevelConfirmed,
  NextLevelDueItem,
  NextLevelMoreConfirmed,
  NextLevelProposal,
  NextLevelStudent,
  NextLevelView,
} from "./types";

const entity = (classId?: string) => ({ entity: { type: "class" as const, id: classId } });
const lower = (id: string) => id.toLowerCase();
const distinct = (xs: string[]) => new Set(xs.map(lower)).size === xs.length;
const LIST_LIMIT = 200;

/** A failed step inside the confirmation's savepoint: thrown to roll everything back, answered as the Result. */
class Abort extends Error {
  constructor(readonly result: Result<never>) {
    super("next-level step failed");
  }
}
const abortOn = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Abort(r as Result<never>);
  return r.data;
};

type ClassRow = {
  id: string;
  branchId: string;
  courseId: string;
  courseName: string;
  code: string;
  name: string;
  status: ClassStatus;
  teacherId: string | null;
  roomId: string | null;
  maxStudents: number;
  minStudents: number | null;
};

/** The class (locked when `lock`), or null when the caller cannot see it (RLS: another center or branch). */
async function loadClass(tx: Tx, ctx: PermissionContext, classId: string, lock: boolean): Promise<ClassRow | null> {
  const q = tx
    .select({
      id: schoolClass.id,
      branchId: schoolClass.branchId,
      courseId: schoolClass.courseId,
      courseName: course.name,
      code: schoolClass.code,
      name: schoolClass.name,
      status: schoolClass.status,
      teacherId: schoolClass.teacherId,
      roomId: schoolClass.roomId,
      maxStudents: schoolClass.maxStudents,
      minStudents: schoolClass.minStudents,
    })
    .from(schoolClass)
    .innerJoin(course, and(eq(course.tenantId, schoolClass.tenantId), eq(course.id, schoolClass.courseId)))
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, classId)));
  const [row] = lock ? await q.for("update", { of: schoolClass }) : await q;
  return row ?? null;
}

const canWriteHere = (ctx: PermissionContext, branchId: string) => can(ctx, "write", "next_level", branchId);

// -------------------------------------------------------------------------------------------
// The clash preview of a proposed next class (the same check as a new class's form, #100)

type DraftInput = {
  branchId: string;
  courseId: string;
  startDate: string;
  slots: Slot[];
  teacherId: string | null;
  roomId: string | null;
  maxStudents: number | null;
  studentIds: string[];
};

async function emptyPreview(tx: Tx, ctx: PermissionContext, timeZone: string): Promise<ClassClashPreview> {
  const s = await getTenantSettings(tx, ["schedule.travel_buffer_minutes", "schedule.clash_override_roles"]);
  return {
    clashes: [],
    blocked: false,
    needsOverride: false,
    canOverride: (s["schedule.clash_override_roles"] as readonly string[]).includes(ctx.role),
    travelBufferMinutes: s["schedule.travel_buffer_minutes"],
    sessionCount: 0,
    plannedEndDate: null,
    timeZone,
    guests: [],
    notice: null,
  };
}

/** The #100 report for the sessions the proposed class would have; students' clashes are included for information. */
async function proposalReport(tx: Tx, ctx: PermissionContext, input: DraftInput, timeZone: string): Promise<ClassClashPreview> {
  const plan = await planClassSessions(tx, ctx, input);
  if (plan.sessions.length === 0) return emptyPreview(tx, ctx, timeZone);
  const report = await checkClashes(tx, ctx, {
    branchId: input.branchId,
    sessions: plan.sessions,
    maxStudents: input.maxStudents,
    studentIds: input.studentIds.slice(0, Math.min(MAX_CLASH_STUDENTS, MAX_PREVIEW_STUDENTS)),
  });
  return { ...report, sessionCount: plan.sessions.length, plannedEndDate: plan.plannedEndDate, timeZone, guests: [], notice: null };
}

// -------------------------------------------------------------------------------------------
// Read: the proposal of one class

const classIdSchema = z.strictObject({ classId: z.uuid() });

/** Today and the lead days of the setting; the tenant's zone. */
async function clock(tx: Tx, ctx: PermissionContext, now: Date) {
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const settings = await getTenantSettings(tx, ["schedule.next_level_lead_days"]);
  return { timeZone, today: todayIn(timeZone, now), leadDays: settings["schedule.next_level_lead_days"] as number | null };
}

type SuccessorRow = { id: string; code: string; name: string; status: ClassStatus; start_date: string; has_sessions: boolean; waiting_count: number };

async function loadSuccessor(tx: Tx, ctx: PermissionContext, classId: string): Promise<SuccessorRow | null> {
  const rows = (await tx.execute(sql`select x.id::text, x.code, x.name, x.status, x.start_date::text,
      exists (select 1 from class_session s where s.tenant_id = x.tenant_id and s.class_id = x.id) as has_sessions,
      (select count(*)::int from waiting_list_entry w where w.tenant_id = x.tenant_id and w.class_id = x.id and w.status = 'waiting') as waiting_count
    from class x
   where x.tenant_id = ${ctx.tenantId} and x.preceding_class_id = ${classId}::uuid and x.status <> 'cancelled'`)) as unknown as SuccessorRow[];
  return rows[0] ?? null;
}

type StudentRow = {
  student_id: string;
  student_code: string;
  full_name: string;
  enrolment_id: string;
  next_enrolment_id: string | null;
  entry_id: string | null;
  entry_status: WaitingListStatus | null;
  offered_at: Date | string | null;
  placed: boolean;
};

async function loadStudents(
  tx: Tx,
  ctx: PermissionContext,
  c: { classId: string; branchId: string; nextCourseId: string; successorId: string | null; lastDate: string; today: string },
): Promise<NextLevelStudent[]> {
  const rows = (await tx.execute(sql`select s.id::text as student_id, s.student_code, s.full_name, ce.enrolment_id::text as enrolment_id,
      (select e.id::text from enrolment e where e.tenant_id = ce.tenant_id and e.student_id = s.id and e.course_id = ${c.nextCourseId}::uuid
         and e.branch_id = ${c.branchId}::uuid and e.status = 'active' order by e.created_at, e.id limit 1) as next_enrolment_id,
      w.id::text as entry_id, w.status as entry_status, w.offered_at,
      exists (select 1 from class_enrolment pe where pe.tenant_id = ce.tenant_id and pe.class_id = ${c.successorId}::uuid and pe.student_id = s.id
                and pe.tag = 'regular' and (pe.left_on is null or pe.left_on >= ${c.today}::date)) as placed
    from class_enrolment ce
    join student s on s.tenant_id = ce.tenant_id and s.id = ce.student_id
    join enrolment en on en.tenant_id = ce.tenant_id and en.id = ce.enrolment_id and en.status = 'active'
    left join lateral (select w2.id, w2.status, w2.offered_at from waiting_list_entry w2
                        where w2.tenant_id = ce.tenant_id and w2.class_id = ${c.successorId}::uuid and w2.student_id = s.id
                        order by (w2.status = 'withdrawn'), w2.added_at desc, w2.id limit 1) w on true
   where ce.tenant_id = ${ctx.tenantId} and ce.class_id = ${c.classId}::uuid and ce.tag = 'regular' and ce.enrolment_id is not null
     and ce.joined_on <= ${c.lastDate}::date and (ce.left_on is null or ce.left_on >= ${c.lastDate}::date)
     and not exists (select 1 from transfer t where t.tenant_id = en.tenant_id and t.from_enrolment_id = en.id)
   order by s.full_name, s.student_code, s.id`)) as unknown as StudentRow[];
  const renewals = await renewalsForEnrolments(tx, ctx, rows.map((r) => r.enrolment_id));
  return rows.map((r) => {
    const rn = renewals.get(r.enrolment_id) ?? null;
    const waiting = r.entry_id && r.entry_status ? { entryId: r.entry_id, status: r.entry_status, offeredAt: r.offered_at ? new Date(r.offered_at).toISOString() : null } : null;
    return {
      studentId: r.student_id,
      studentCode: r.student_code,
      fullName: r.full_name,
      enrolmentId: r.enrolment_id,
      renewal: rn ? { id: rn.id, status: rn.status as RenewalStatus, dueReason: rn.dueReason as RenewalDueReason } : null,
      nextEnrolmentId: r.next_enrolment_id,
      waiting,
      placed: r.placed,
      defaultTicked: defaultTicked({ renewalStatus: rn?.status ?? null, waiting: waiting?.status === "waiting", placed: r.placed }),
    };
  });
}

async function patternOf(tx: Tx, ctx: PermissionContext, classId: string): Promise<Slot[]> {
  const rows = await tx
    .select({ weekday: classPattern.weekday, startTime: classPattern.startTime, endTime: classPattern.endTime })
    .from(classPattern)
    .where(and(eq(classPattern.tenantId, ctx.tenantId), eq(classPattern.classId, classId)));
  return sortSlots(rows.map((s) => ({ weekday: s.weekday, startTime: toHhMm(s.startTime), endTime: toHhMm(s.endTime) })));
}

/** The proposal of a due class: the next class's fields, the class's teacher and room when free, and the clash report. */
async function buildProposal(
  tx: Tx,
  ctx: PermissionContext,
  cls: ClassRow,
  nextCourse: { id: string; name: string },
  c: { lastDate: string; today: string; timeZone: string; students: NextLevelStudent[] },
): Promise<NextLevelProposal> {
  const slots = await patternOf(tx, ctx, cls.id);
  const startDate = proposedStartDate(c.lastDate, slots, c.today);
  const taken = (await tx
    .select({ code: schoolClass.code })
    .from(schoolClass)
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.branchId, cls.branchId)))).map((r) => r.code);
  const ticked = c.students.filter((s) => s.defaultTicked).map((s) => s.studentId);

  // The class's teacher and room stay only when they can take the new sessions and nothing clashes.
  let teacherId = cls.teacherId;
  let roomId = cls.roomId;
  if (teacherId && roomId) {
    const notReady = await sessionReadiness(tx, ctx, cls.branchId, teacherId, roomId);
    if (notReady && !notReady.ok) {
      if (notReady.error.fields?.teacherId) teacherId = null;
      if (notReady.error.fields?.roomId) roomId = null;
    }
  }
  const draft = { branchId: cls.branchId, courseId: nextCourse.id, startDate, slots, maxStudents: cls.maxStudents, studentIds: ticked };
  let preview = await proposalReport(tx, ctx, { ...draft, teacherId, roomId }, c.timeZone);
  const busy = (kind: "teacher" | "room") => preview.clashes.some((x: Clash) => x.kind === kind);
  const teacherBusy = teacherId !== null && busy("teacher");
  const roomBusy = roomId !== null && busy("room");
  if (teacherBusy) teacherId = null;
  if (roomBusy) roomId = null;
  // A teacher or room taken out of the proposal also takes its clashes out of the report.
  if (teacherBusy || roomBusy) preview = await proposalReport(tx, ctx, { ...draft, teacherId, roomId }, c.timeZone);
  return {
    courseId: nextCourse.id,
    startDate,
    slots,
    teacherId,
    roomId,
    teacherBusy,
    roomBusy,
    maxStudents: cls.maxStudents,
    minStudents: cls.minStudents,
    code: suggestCode(cls.code, taken),
    name: suggestName(nextCourse.name, cls.name),
    preview: preview.sessionCount === 0 ? null : preview,
  };
}

async function loadView(tx: Tx, ctx: PermissionContext, classId: string, now: Date, lock = false, withProposal = true): Promise<Result<NextLevelView>> {
  const cls = await loadClass(tx, ctx, classId, lock);
  if (!cls) return fail("not_found");
  authorize(ctx, "read", "next_level", cls.branchId, entity(cls.id));
  const { timeZone, today, leadDays } = await clock(tx, ctx, now);
  const [{ last_date: lastDate }] = (await tx.execute(sql`select to_char(max((s.starts_at at time zone ${timeZone})::date), 'YYYY-MM-DD') as last_date
      from class_session s where s.tenant_id = ${ctx.tenantId} and s.class_id = ${cls.id}::uuid and s.status <> 'cancelled'`)) as unknown as { last_date: string | null }[];
  const last = latestDate(lastDate ? [lastDate] : []);
  const rule = await nextCourseRule(tx, ctx, { courseId: cls.courseId, branchId: cls.branchId });
  const nextCourse = rule ? { id: rule.nextCourseId, name: rule.nextCourseName } : null;
  const successor = await loadSuccessor(tx, ctx, cls.id);
  const state = nextLevelState({ classStatus: cls.status, lastSessionDate: last, leadDays, hasNextCourse: nextCourse !== null, hasSuccessor: successor !== null, today });
  const base = {
    class: { id: cls.id, code: cls.code, name: cls.name, branchId: cls.branchId, courseId: cls.courseId, courseName: cls.courseName, status: cls.status, lastSessionDate: last },
    state,
    leadDays,
    availableFrom: availableFrom(last, leadDays),
    nextCourse,
    timeZone,
    today,
  };
  const successorView = successor
    ? {
        id: successor.id,
        code: successor.code,
        name: successor.name,
        status: successor.status,
        startDate: successor.start_date,
        unscheduled: successor.status === "planned" && !successor.has_sessions,
        waitingCount: successor.waiting_count,
      }
    : null;
  // A class in state none has no proposal, but its next-level class (when there is one) stays reachable (#406).
  const empty = { proposal: null, successor: state === "none" ? successorView : null, students: [], canConfirm: false };
  if ((state !== "due" && state !== "confirmed") || !nextCourse || !last) return ok({ ...base, ...empty });
  const students = await loadStudents(tx, ctx, { classId: cls.id, branchId: cls.branchId, nextCourseId: nextCourse.id, successorId: successor?.id ?? null, lastDate: last, today });
  const proposal = state === "due" && withProposal ? await buildProposal(tx, ctx, cls, nextCourse, { lastDate: last, today, timeZone, students }) : null;
  return ok({
    ...base,
    proposal,
    successor: successorView,
    students,
    canConfirm: canWriteHere(ctx, cls.branchId),
  });
}

/** The class's next-level proposal: its state, the proposed class and clashes (when due), the students and their status. */
export async function getNextLevelProposal(tx: Tx, ctx: PermissionContext, raw: unknown, now: Date = new Date()): Promise<Result<NextLevelView>> {
  authorize(ctx, "read", "next_level", null, entity());
  const parsed = classIdSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  return loadView(tx, ctx, lower(parsed.data.classId), now);
}

// -------------------------------------------------------------------------------------------
// Read: the classes that need a proposal (the class list's count and filter)

const listSchema = z.strictObject({ branchId: z.uuid().optional() });

/** Open or planned classes whose proposal is due and not confirmed yet, at the caller's branches (one statement). */
export async function listNextLevelDue(
  tx: Tx,
  ctx: PermissionContext,
  raw: unknown,
  now: Date = new Date(),
): Promise<Result<{ items: NextLevelDueItem[]; count: number }>> {
  authorize(ctx, "read", "next_level", null, entity());
  const parsed = listSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  let branchIds = allowedBranchIdsFor(ctx, "read", "next_level");
  if (parsed.data.branchId) branchIds = branchIds.filter((b) => b === lower(parsed.data.branchId!));
  const { timeZone, today, leadDays } = await clock(tx, ctx, now);
  if (branchIds.length === 0 || leadDays === null) return ok({ items: [], count: 0 });
  const rows = (await tx.execute(sql`select c.id::text as class_id, c.code, c.name, c.branch_id::text as branch_id, ls.last_date, nc.name as next_course_name
    from class c
    cross join lateral (select to_char(max((s.starts_at at time zone ${timeZone})::date), 'YYYY-MM-DD') as last_date, max((s.starts_at at time zone ${timeZone})::date) as last_day
                          from class_session s where s.tenant_id = c.tenant_id and s.class_id = c.id and s.status <> 'cancelled') ls
    join renewal_rule rr on rr.tenant_id = c.tenant_id and rr.course_id = c.course_id and rr.branch_id = c.branch_id and rr.next_course_id is not null
    join course_branch cb on cb.tenant_id = c.tenant_id and cb.course_id = rr.next_course_id and cb.branch_id = c.branch_id
    join course nc on nc.tenant_id = c.tenant_id and nc.id = rr.next_course_id
   where c.tenant_id = ${ctx.tenantId} and c.branch_id = any(${`{${branchIds.join(",")}}`}::uuid[]) and c.status in ('open', 'planned')
     and ls.last_day is not null and ls.last_day - ${leadDays}::int <= ${today}::date
     and not exists (select 1 from class x where x.tenant_id = c.tenant_id and x.preceding_class_id = c.id and x.status <> 'cancelled')
   order by ls.last_day, c.id
   limit ${LIST_LIMIT}`)) as unknown as { class_id: string; code: string; name: string; branch_id: string; last_date: string; next_course_name: string }[];
  const items = rows.map((r) => ({ classId: r.class_id, code: r.code, name: r.name, branchId: r.branch_id, lastSessionDate: r.last_date, nextCourseName: r.next_course_name }));
  return ok({ items, count: items.length });
}

// -------------------------------------------------------------------------------------------
// Preview: the clash panel while the manager changes the proposal

const draftFields = {
  startDate: z.iso.date(),
  slots: z.array(slotSchema).min(1).max(MAX_SLOTS),
  teacherId: z.uuid().nullable(),
  roomId: z.uuid().nullable(),
  maxStudents: z.number().int().min(1).max(MAX_CLASS_SIZE),
};
const previewSchema = z.strictObject({
  classId: z.uuid(),
  ...draftFields,
  studentIds: z.array(z.uuid()).max(MAX_PREVIEW_STUDENTS).refine(distinct, "duplicate"),
});

/** The #100 clash report of the proposal as edited (what `confirmNextLevel` would find), student clashes included; writes nothing. */
export async function previewNextLevel(tx: Tx, ctx: PermissionContext, raw: unknown): Promise<Result<ClassClashPreview>> {
  authorize(ctx, "read", "next_level", null, entity());
  const parsed = previewSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const cls = await loadClass(tx, ctx, lower(input.classId), false);
  if (!cls) return fail("not_found");
  authorize(ctx, "read", "next_level", cls.branchId, entity(cls.id));
  // The same check as a new class's form (teachers, rooms and the plan are checked for a planner).
  if (slotProblems(input.slots).length > 0) return fail("validation.invalid", { fields: { slots: "validation.invalid" } });
  const rule = await nextCourseRule(tx, ctx, { courseId: cls.courseId, branchId: cls.branchId });
  if (!rule) return fail("next_level.not_due");
  if (!(await references(tx, ctx, cls.branchId, input.teacherId, input.roomId))) return fail("not_found");
  if (input.teacherId && input.roomId) {
    const notReady = await sessionReadiness(tx, ctx, cls.branchId, input.teacherId, input.roomId);
    if (notReady) return notReady;
  }
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const report = await proposalReport(
    tx,
    ctx,
    { branchId: cls.branchId, courseId: rule.nextCourseId, startDate: input.startDate, slots: input.slots, teacherId: input.teacherId, roomId: input.roomId, maxStudents: input.maxStudents, studentIds: input.studentIds },
    timeZone,
  );
  return ok(report);
}

// -------------------------------------------------------------------------------------------
// Confirm

const text = (max: number) =>
  z
    .string()
    .transform((s) => s.normalize("NFC").trim().replace(/\s+/g, " "))
    .pipe(z.string().min(1).max(max));

const confirmSchema = z.strictObject({
  classId: z.uuid(),
  code: text(MAX_CODE_LENGTH),
  name: text(MAX_NAME_LENGTH),
  ...draftFields,
  minStudents: z.number().int().min(1).max(MAX_CLASS_SIZE).nullable(),
  studentIds: z.array(z.uuid()).min(1).max(MAX_CONFIRM_STUDENTS).refine(distinct, "duplicate"),
  clashOverride: z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish(),
});

type Opened = { renewalsOpened: number; tasksCreated: number };

/** Steps 3 of the confirmation: the early renewals and their tasks for the students, then their audit entries. */
async function openRenewals(
  tx: Tx,
  ctx: PermissionContext,
  enrolmentIds: string[],
  nextCourseId: string,
  request: ClassDeps["request"],
): Promise<Result<Opened>> {
  let changes: SyncedRenewal[];
  try {
    changes = await tx.transaction(async (sp) => {
      const rows = (await sp.execute(
        sql`select renewal_id, follow_up_task_id, enrolment_id, branch_id, change
              from app_renewal_open_next_level(${`{${enrolmentIds.join(",")}}`}::uuid[], ${nextCourseId}::uuid)`,
      )) as unknown as { renewal_id: string; follow_up_task_id: string | null; enrolment_id: string; branch_id: string; change: SyncedRenewal["change"] }[];
      return rows.map((r) => ({ renewalId: r.renewal_id, taskId: r.follow_up_task_id, enrolmentId: r.enrolment_id, branchId: r.branch_id, change: r.change }));
    });
  } catch (e) {
    const c = pgError(e);
    if (c.constraint_name === "renewal_next_level_enrolment" || c.constraint_name === "renewal_next_course_branch") return fail("conflict.stale");
    throw e;
  }
  await auditRenewalSync(tx, changes, { request });
  return ok({
    renewalsOpened: changes.filter((c) => c.change === "created" || c.change === "renewed").length,
    tasksCreated: changes.filter((c) => c.change === "task").length,
  });
}

async function auditConfirmed(
  tx: Tx,
  d: { classId: string; branchId: string; precedingClassId: string; courseId: string; created: boolean; scheduleLater: boolean; confirmed: number } & Opened,
  request: ClassDeps["request"],
) {
  await writeAudit(tx, {
    action: "class.next_level_confirmed",
    entityType: "class",
    entityId: d.classId,
    branchId: d.branchId,
    metadata: {
      precedingClassId: d.precedingClassId,
      courseId: d.courseId,
      created: d.created,
      scheduleLater: d.scheduleLater,
      confirmed: d.confirmed,
      renewalsOpened: d.renewalsOpened,
      tasksCreated: d.tasksCreated,
    },
    request,
  });
}

/** Runs `fn` in a savepoint; a failed step (Abort) or a failed Result rolls the whole confirmation back and is answered as its Result. */
async function atomic<T>(tx: Tx, fn: (sp: Tx) => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await tx.transaction(async (sp) => {
      const r = await fn(sp);
      if (!r.ok) throw new Abort(r as Result<never>);
      return r;
    });
  } catch (e) {
    if (e instanceof Abort) return e.result as Result<T>;
    throw e;
  }
}

/**
 * The manager confirms the proposal (as edited): the next-level class is created (a planned class, with
 * sessions when a teacher and room are given), the chosen students wait on its list marked offered, and
 * their renewals open early with a follow-up task. All or nothing.
 */
export async function confirmNextLevel(deps: ClassDeps, ctx: PermissionContext, raw: unknown): Promise<Result<NextLevelConfirmed>> {
  authorize(ctx, "write", "next_level", null, entity());
  const parsed = confirmSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const classId = lower(input.classId);
  const studentIds = input.studentIds.map(lower);
  const now = deps.now?.() ?? new Date();
  return atomic(deps.tx, async (sp) => {
    const cls = await loadClass(sp, ctx, classId, true);
    if (!cls) return fail("not_found");
    authorize(ctx, "write", "next_level", cls.branchId, entity(cls.id));
    // The proposal (teacher, room and clash report) is not read here: the manager's edited values are checked by createClass.
    const view = abortOn(await loadView(sp, ctx, classId, now, false, false));
    if (view.state === "confirmed") return fail("next_level.already_confirmed");
    if (view.state !== "due" || !view.nextCourse) return fail("next_level.not_due");
    const byId = new Map(view.students.map((s) => [s.studentId, s]));
    if (studentIds.some((id) => !byId.has(id))) return fail("next_level.student_not_in_class");

    const scheduleLater = input.teacherId === null || input.roomId === null;
    let created;
    try {
      created = abortOn(
        await createClass(
          { ...deps, tx: sp },
          ctx,
          {
            branchId: cls.branchId,
            courseId: view.nextCourse.id,
            code: input.code,
            name: input.name,
            startDate: input.startDate,
            slots: input.slots,
            teacherId: input.teacherId,
            roomId: input.roomId,
            maxStudents: input.maxStudents,
            minStudents: input.minStudents,
            scheduleLater,
            clashOverride: input.clashOverride ?? null,
          },
          { precedingClassId: cls.id },
        ),
      );
    } catch (e) {
      if (e instanceof Abort) throw e;
      const c = pgError(e);
      if (c.code === "23505" && c.constraint_name === "class_tenant_preceding_class_key") return fail("next_level.already_confirmed");
      throw e;
    }
    const newId = created.id;
    const [stats] = (await sp.execute(sql`select count(s.id)::int as sessions, to_char(c.planned_end_date, 'YYYY-MM-DD') as planned_end
        from class c left join class_session s on s.tenant_id = c.tenant_id and s.class_id = c.id
       where c.tenant_id = ${ctx.tenantId} and c.id = ${newId}::uuid group by c.planned_end_date`)) as unknown as { sessions: number; planned_end: string | null }[];

    const today = todayIn(view.timeZone, now);
    abortOn(await insertWaitingEntries(sp, ctx, { id: newId, branchId: cls.branchId, minStudents: input.minStudents }, studentIds, { today, offer: true, via: "next_level", request: deps.request }));
    const opened = abortOn(await openRenewals(sp, ctx, studentIds.map((id) => byId.get(id)!.enrolmentId), view.nextCourse.id, deps.request));
    await auditConfirmed(sp, { classId: newId, branchId: cls.branchId, precedingClassId: cls.id, courseId: view.nextCourse.id, created: true, scheduleLater, confirmed: studentIds.length, ...opened }, deps.request);
    return ok({
      classId: newId,
      scheduled: !scheduleLater,
      sessions: stats?.sessions ?? 0,
      plannedEndDate: stats?.planned_end ?? null,
      confirmed: studentIds.length,
      renewalsOpened: opened.renewalsOpened,
      tasksCreated: opened.tasksCreated,
      clashWarnings: created.clashWarnings,
      overRoomCapacity: created.overRoomCapacity,
    });
  });
}

const moreSchema = z.strictObject({
  classId: z.uuid(),
  studentIds: z.array(z.uuid()).min(1).max(MAX_CONFIRM_STUDENTS).refine(distinct, "duplicate"),
});

/** More students of the class for the confirmed next-level class (still planned): waiting list, offered, renewals. */
export async function confirmMoreNextLevelStudents(deps: ClassDeps, ctx: PermissionContext, raw: unknown): Promise<Result<NextLevelMoreConfirmed>> {
  authorize(ctx, "write", "next_level", null, entity());
  const parsed = moreSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const classId = lower(parsed.data.classId);
  const studentIds = parsed.data.studentIds.map(lower);
  const now = deps.now?.() ?? new Date();
  return atomic(deps.tx, async (sp) => {
    const cls = await loadClass(sp, ctx, classId, true);
    if (!cls) return fail("not_found");
    authorize(ctx, "write", "next_level", cls.branchId, entity(cls.id));
    const view = abortOn(await loadView(sp, ctx, classId, now));
    if (view.state !== "confirmed" || !view.successor || !view.nextCourse) return fail("next_level.not_due");
    const successor = await loadClass(sp, ctx, view.successor.id, true);
    if (!successor) return fail("not_found");
    if (successor.status !== "planned") return fail("waiting_list.class_not_planned");
    const byId = new Map(view.students.map((s) => [s.studentId, s]));
    if (studentIds.some((id) => !byId.has(id))) return fail("next_level.student_not_in_class");
    const today = todayIn(view.timeZone, now);
    abortOn(await insertWaitingEntries(sp, ctx, { id: successor.id, branchId: successor.branchId, minStudents: successor.minStudents }, studentIds, { today, offer: true, via: "next_level", request: deps.request }));
    const opened = abortOn(await openRenewals(sp, ctx, studentIds.map((id) => byId.get(id)!.enrolmentId), view.nextCourse.id, deps.request));
    await auditConfirmed(
      sp,
      { classId: successor.id, branchId: successor.branchId, precedingClassId: cls.id, courseId: view.nextCourse.id, created: false, scheduleLater: view.successor.unscheduled, confirmed: studentIds.length, ...opened },
      deps.request,
    );
    return ok({ confirmed: studentIds.length, ...opened });
  });
}

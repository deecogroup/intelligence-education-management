// Substitutes (issue #106, slice C; architecture.md section 4 "Migrated: substitutes"; defaults rows
// 12, 35, 40, 55, 225, 244, 250, 251). Rules:
// - Who: `substitutes` (owner any branch, branch manager their branches) reads the picker and sets,
//   changes or removes a lesson's substitute; HR, accountants, sales and teachers get 403 (audited).
//   A session of another branch or tenant is `not_found` (row-level security).
// - The picker (AC1): active teachers of the center (every branch), ranked by ./rules.ts, in a fixed
//   number of statements whatever the number of teachers. Teachers of other branches are labelled; a
//   clash is only { otherBranch, travel } and availability a verdict, never the other class, hours or
//   leave (AC4, defaults rows 35 and 244).
// - A save (AC2, AC3, AC5): one transaction; lock order class, session, then an advisory lock on the
//   substitute; the clash check of #100 (teacher + availability kinds) with its override rules; the
//   `class_session.substitute_teacher_id` update (the database writes the `substitution` row and moves
//   the busy slot); the `schedule_change` row of kind `substitute`; the audit entry.
// - No parent message and no notice to the substitute here (out of scope, #139 reads the log).
import { escapeLike } from "@/lib/sql/like";
import { sliceWithTruncation } from "@/lib/sql/page";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { classSession, MANUAL_SCHEDULE_CHANGE_REASON_CODES, SCHEDULE_CHANGE_REASON_CODES, SCHEDULE_NOTE_MAX, schoolClass, scheduleChange, teacher, type Tx } from "@/db";
import { toLocal } from "@/features/classes/plan";
import { auditClashOverride, fieldErrors, gateClashes, lockTeacherAssignment, tenantTimeZone } from "@/features/classes/service";
import type { ClashDraft } from "@/features/clashes/types";
import { addTeacherBranch } from "@/features/teachers/service";
import { CLASH_OVERRIDE_REASON_CODES, writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, can, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings";
import { candidateAvailability, candidateClashes, isSuggested, levelMatch, rankCandidates, substituteEditable } from "./rules";
import { MAX_CANDIDATES, PICKER_QUERY_MAX, type SubstituteCandidate, type SubstitutePicker, type SubstituteSaved, type SubstituteSession, type TimetableItem } from "./types";

type Row = Record<string, unknown>;
const rowsOf = <T>(r: unknown) => r as T[];
const entity = (id?: string) => ({ entity: { type: "class_session" as const, id } });
const uuidList = (ids: readonly string[]) => `{${ids.join(",")}}`;

const idSchema = z.uuid();
const instant = (v: Date | string) => (v instanceof Date ? v : new Date(v));
const note = z
  .string()
  .trim()
  .max(SCHEDULE_NOTE_MAX)
  .nullish()
  .transform((v) => (v ? v : null));
const common = {
  sessionId: idSchema,
  version: z.number().int().min(1),
  reasonCode: z.enum(MANUAL_SCHEDULE_CHANGE_REASON_CODES).nullish(),
  reasonNote: note,
};
const assignSchema = z.strictObject({
  ...common,
  substituteTeacherId: idSchema,
  addBranch: z.boolean().optional(),
  clashOverride: z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish(),
});
const removeSchema = z.strictObject(common);
/** `q`: part of a teacher's name, matched without accents or case (app_fold_text), #364. */
const pickerSchema = z.strictObject({ sessionId: idSchema, q: z.string().trim().max(PICKER_QUERY_MAX).optional() });

type Deps = { tx: Tx; request?: AuditRequest; now?: () => Date };

// -------------------------------------------------------------------------------------------
// The session (statement 1 of the picker; the locked read of a save)

type Loaded = {
  session: SubstituteSession;
  /** Class status, for the "when" rule. */
  classStatus: string;
  rawStatus: string;
  roomId: string | null;
  courseId: string;
  hasRecords: boolean;
};

const SESSION_SELECT = sql`
  select s.id::text, s.version, s.branch_id::text, b.name as branch_name, s.class_id::text, c.code as class_code, c.name as class_name,
         c.status as class_status, c.course_id::text as course_id, co.level as course_level, s.starts_at, s.ends_at, s.status, s.room_id::text,
         s.teacher_id::text, t.full_name as teacher_name, s.substitute_teacher_id::text, st.full_name as substitute_name,
         (exists (select 1 from attendance a where a.tenant_id = s.tenant_id and a.class_session_id = s.id)
          or exists (select 1 from lesson_report r where r.tenant_id = s.tenant_id and r.class_session_id = s.id)) as has_records
    from class_session s
    join class c on c.tenant_id = s.tenant_id and c.id = s.class_id
    join course co on co.tenant_id = c.tenant_id and co.id = c.course_id
    left join branch b on b.id = s.branch_id
    left join teacher t on t.tenant_id = s.tenant_id and t.id = s.teacher_id
    left join teacher st on st.tenant_id = s.tenant_id and st.id = s.substitute_teacher_id`;

function toLoaded(r: Row, now: Date): Loaded {
  const startsAt = instant(r.starts_at as Date | string);
  const endsAt = instant(r.ends_at as Date | string);
  const hasRecords = r.has_records === true;
  const status = r.status as string;
  const classStatus = r.class_status as string;
  const teacherId = (r.teacher_id as string | null) ?? null;
  return {
    classStatus,
    rawStatus: status,
    roomId: (r.room_id as string | null) ?? null,
    courseId: r.course_id as string,
    hasRecords,
    session: {
      id: r.id as string,
      version: Number(r.version),
      branchId: r.branch_id as string,
      branchName: (r.branch_name as string | null) ?? "",
      classId: r.class_id as string,
      classCode: r.class_code as string,
      className: r.class_name as string,
      courseLevel: (r.course_level as string | null) ?? null,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      status: status as "scheduled" | "moved",
      teacherId: teacherId ?? "",
      teacherName: (r.teacher_name as string | null) ?? "",
      substituteTeacherId: (r.substitute_teacher_id as string | null) ?? null,
      substituteName: (r.substitute_name as string | null) ?? null,
      leavePartId: null,
      // A lesson with no class teacher has nobody to stand in for.
      editable: teacherId !== null && substituteEditable({ status, endsAt, hasRecords, classStatus }, now),
    },
  };
}

// -------------------------------------------------------------------------------------------
// The picker (AC1, AC4)

/**
 * Suggested and other teachers for one lesson, ranked. `authorize` runs before any query (HR, accountant,
 * sales and teacher: 403). ONE statement per step (session, settings and zone, candidates, timetables,
 * availability, leave, manage rights), none per teacher.
 */
export async function getSubstitutePicker(tx: Tx, ctx: PermissionContext, raw: unknown, now?: () => Date): Promise<Result<SubstitutePicker>> {
  authorize(ctx, "read", "substitutes", null, entity());
  const parsed = pickerSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const sessionId = parsed.data.sessionId.toLowerCase();
  const query = parsed.data.q ?? "";
  const like = `%${escapeLike(query)}%`;

  const [row] = rowsOf<Row>(await tx.execute(sql`${SESSION_SELECT} where s.tenant_id = ${ctx.tenantId}::uuid and s.id = ${sessionId}::uuid`));
  if (!row) return fail("not_found");
  const { session, courseId } = toLoaded(row, now?.() ?? new Date());
  authorize(ctx, "read", "substitutes", session.branchId, entity(session.id));

  const [settings, timeZone] = await Promise.all([
    getTenantSettings(tx, ["schedule.travel_buffer_minutes", "schedule.clash_override_roles"]),
    tenantTimeZone(tx, ctx.tenantId),
  ]);
  const buffer = settings["schedule.travel_buffer_minutes"];
  const canOverride = (settings["schedule.clash_override_roles"] as readonly string[]).includes(ctx.role);
  const startsAt = new Date(session.startsAt);
  const endsAt = new Date(session.endsAt);

  const found = rowsOf<Row>(
    await tx.execute(sql`
      select t.id::text, t.full_name, t.levels, t.home_branch_id::text, hb.name as home_branch_name,
             exists (select 1 from teacher_branch tb where tb.tenant_id = t.tenant_id and tb.teacher_id = t.id and tb.branch_id = ${session.branchId}::uuid) as at_branch
        from teacher t
        left join branch hb on hb.id = t.home_branch_id
       where t.tenant_id = ${ctx.tenantId}::uuid and t.is_active and t.id is distinct from ${session.teacherId || null}::uuid
         ${query ? sql`and app_fold_text(t.full_name) like app_fold_text(${like})` : sql``}
       order by (t.id = ${session.substituteTeacherId}::uuid) desc nulls last, lower(t.full_name), t.id
       limit ${MAX_CANDIDATES + 1}`),
  );
  const { page: people, truncated } = sliceWithTruncation(found, MAX_CANDIDATES);
  if (people.length === 0) return ok(picker(ctx, session, [], buffer, canOverride, timeZone, query, false));
  const ids = people.map((p) => p.id as string);
  const idArray = uuidList(ids);

  const timetable = rowsOf<Row>(
    await tx.execute(sql`
      select c.id::text as teacher_id, t.kind, t.starts_at, t.ends_at, t.branch_id::text as branch_id, t.class_session_id::text as class_session_id, t.status
        from unnest(${idArray}::uuid[]) as c(id)
        cross join lateral app_teacher_timetable(c.id, ${startsAt.toISOString()}::timestamptz - make_interval(mins => ${buffer}::int),
                                                 ${endsAt.toISOString()}::timestamptz + make_interval(mins => ${buffer}::int)) t`),
  );
  const availability = rowsOf<Row>(
    await tx.execute(sql`
      select teacher_id::text, at_session_branch, weekday::int as weekday, kind, start_time::text as start_time, end_time::text as end_time,
             valid_from::text as valid_from, valid_to::text as valid_to
        from app_substitute_availability(${session.id}::uuid, ${idArray}::uuid[])`),
  );
  session.leavePartId = await leavePartOf(tx, session);

  // #364 item 5: who has no pay rate at the lesson's branch for this course and day (a lesson they cover would be
  // unpriced on the pay statement). Only for a caller who reads teacher pay at that branch (the owner, a branch
  // manager of it): row-level security hides rates from everyone else, so for them it is unknown (null), never "none".
  const readsPay = can(ctx, "read", "teacher_pay", session.branchId);
  const unpriced = new Set<string>();
  if (readsPay) {
    const priced = rowsOf<Row>(
      await tx.execute(sql`
        select c.id::text as teacher_id, (p.id is not null) as priced
          from unnest(${idArray}::uuid[]) as c(id)
          cross join lateral app_pay_rate_pick(c.id, ${session.branchId}::uuid, ${courseId}::uuid, ${toLocal(startsAt, timeZone).date}::date) p`),
    );
    for (const r of priced) if (r.priced !== true) unpriced.add(r.teacher_id as string);
  }

  // Who may be given the lesson's branch: rights on it and on the teacher's home branch (statement only when needed).
  const away = [...new Set(people.filter((p) => p.at_branch !== true).map((p) => p.home_branch_id as string))];
  const manage = new Map<string, boolean>();
  if (away.length > 0) {
    const rights = rowsOf<Row>(
      await tx.execute(sql`select b::text as branch_id, app_can_manage_teacher(b) as ok from unnest(${uuidList([session.branchId, ...away])}::uuid[]) as m(b)`),
    );
    for (const r of rights) manage.set(r.branch_id as string, r.ok === true);
  }

  const start = toLocal(startsAt, timeZone);
  const local = { date: start.date, weekday: start.weekday, startTime: start.time, endTime: toLocal(endsAt, timeZone).time };
  const itemsOf = new Map<string, TimetableItem[]>();
  for (const r of timetable) {
    const list = itemsOf.get(r.teacher_id as string) ?? [];
    list.push({
      teacherId: r.teacher_id as string,
      kind: r.kind as TimetableItem["kind"],
      startsAt: instant(r.starts_at as Date | string),
      endsAt: instant(r.ends_at as Date | string),
      branchId: r.branch_id as string,
      classSessionId: (r.class_session_id as string | null) ?? null,
      status: (r.status as string | null) ?? null,
    });
    itemsOf.set(r.teacher_id as string, list);
  }
  const rowsOfTeacher = new Map<string, (Parameters<typeof candidateAvailability>[0][number])[]>();
  for (const r of availability) {
    const list = rowsOfTeacher.get(r.teacher_id as string) ?? [];
    list.push({
      atSessionBranch: r.at_session_branch === true,
      weekday: Number(r.weekday),
      kind: r.kind as "available" | "day_off",
      startTime: (r.start_time as string | null) ?? null,
      endTime: (r.end_time as string | null) ?? null,
      validFrom: r.valid_from as string,
      validTo: (r.valid_to as string | null) ?? null,
    });
    rowsOfTeacher.set(r.teacher_id as string, list);
  }

  const sessionForClash = { id: session.id, startsAt, endsAt, branchId: session.branchId };
  const candidates: SubstituteCandidate[] = people.map((p) => {
    const teacherId = p.id as string;
    const home = p.home_branch_id as string;
    const atBranch = p.at_branch === true;
    const canAssign = atBranch || (manage.get(session.branchId) === true && manage.get(home) === true);
    const base: Omit<SubstituteCandidate, "suggested"> = {
      teacherId,
      fullName: p.full_name as string,
      levels: (p.levels as string[] | null) ?? [],
      levelMatch: levelMatch(session.courseLevel, (p.levels as string[] | null) ?? []),
      availability: candidateAvailability(rowsOfTeacher.get(teacherId) ?? [], local),
      clashes: candidateClashes(sessionForClash, itemsOf.get(teacherId) ?? [], buffer),
      atBranch,
      otherBranch: home !== session.branchId,
      // Only to someone who holds the home branch (defaults rows 35, 244): otherwise just "another branch".
      homeBranchName: home !== session.branchId && can(ctx, "read", "substitutes", home) ? ((p.home_branch_name as string | null) ?? null) : null,
      needsBranch: !atBranch,
      canAssign,
      current: teacherId === session.substituteTeacherId,
      noPayRate: readsPay ? unpriced.has(teacherId) : null,
    };
    return { ...base, suggested: isSuggested(base) };
  });
  return ok(picker(ctx, session, candidates, buffer, canOverride, timeZone, query, truncated));
}

function picker(ctx: PermissionContext, session: SubstituteSession, candidates: SubstituteCandidate[], travelBufferMinutes: number, canOverride: boolean, timeZone: string, query: string, truncated: boolean): SubstitutePicker {
  return { session, ...rankCandidates(candidates), travelBufferMinutes, canOverride, canSetPayRate: can(ctx, "write", "teacher_pay", session.branchId), timeZone, query, truncated };
}

// -------------------------------------------------------------------------------------------
// Saves (AC2, AC3, AC5)

type Locked = { loaded: Loaded; classId: string };

/** Class then session locked FOR UPDATE (lock order as #101), the refusals of the contract's step 3. */
async function lockAndCheck(deps: Deps, ctx: PermissionContext, sessionId: string, version: number): Promise<Result<Locked>> {
  const { tx } = deps;
  const [head] = await tx
    .select({ classId: classSession.classId })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, sessionId)));
  if (!head) return fail("not_found");
  const [cls] = await tx
    .select({ id: schoolClass.id })
    .from(schoolClass)
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), eq(schoolClass.id, head.classId)))
    .for("update");
  if (!cls) return fail("not_found");
  await tx
    .select({ id: classSession.id })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, sessionId)))
    .for("update");
  const [row] = rowsOf<Row>(await tx.execute(sql`${SESSION_SELECT} where s.tenant_id = ${ctx.tenantId}::uuid and s.id = ${sessionId}::uuid`));
  if (!row) return fail("not_found");
  const now = deps.now?.() ?? new Date();
  const loaded = toLoaded(row, now);
  const { session } = loaded;
  authorize(ctx, "write", "substitutes", session.branchId, entity(session.id));
  if (session.version !== version) return fail("conflict.stale");
  if (loaded.rawStatus === "taught") return fail("class_sessions.taught");
  if (loaded.rawStatus === "cancelled") return fail("class_sessions.cancelled");
  if (loaded.classStatus !== "planned" && loaded.classStatus !== "open") return fail("classes.class_closed");
  if (now.getTime() >= new Date(session.endsAt).getTime()) return fail("substitutes.session_over");
  if (loaded.hasRecords) return fail("substitutes.session_recorded");
  // A lesson with no class teacher has nobody to stand in for.
  if (!session.teacherId) return fail("validation.invalid");
  return ok({ loaded, classId: session.classId });
}

type PgError = { code?: string; constraint_name?: string; message?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

/** The guard's refusals a save can meet (0015), as the contract's answers; anything else rethrows. */
function writeFailure(e: unknown): Result<never> {
  const c = pgError(e);
  if (c.code === "23514" && c.message === "the substitute does not teach at this branch") return fail("substitutes.not_at_branch");
  if (c.code === "23514" && c.message === "the substitute is not active") return fail("classes.teacher_inactive");
  throw e;
}

class Stale extends Error {}

/** The approved leave part that puts the lesson on the needs-substitute list now, if any. */
async function leavePartOf(tx: Tx, session: SubstituteSession): Promise<string | null> {
  const [part] = rowsOf<Row>(
    await tx.execute(sql`
      select leave_request_part_id::text as part_id
        from app_leave_needs_substitute(${uuidList([session.branchId])}::uuid[], ${session.startsAt}::timestamptz, ${session.endsAt}::timestamptz)
       where class_session_id = ${session.id}::uuid`),
  );
  return (part?.part_id as string | undefined) ?? null;
}

/** The session write and its log row and audit, in a savepoint so a refusal leaves nothing behind. */
async function writeChange(
  deps: Deps,
  ctx: PermissionContext,
  s: Locked,
  next: string | null,
  input: { version: number; reasonCode?: (typeof SCHEDULE_CHANGE_REASON_CODES)[number] | null; reasonNote: string | null },
  before: (sp: Tx) => Promise<void>,
  audit: (sp: Tx, changeId: string, leavePartId: string | null) => Promise<void>,
): Promise<Result<{ version: number; changeId: string }>> {
  const { session } = s.loaded;
  try {
    return ok(
      await deps.tx.transaction(async (sp) => {
        await before(sp);
        const leaveBefore = next === null ? null : await leavePartOf(sp, session);
        const updated = await sp
          .update(classSession)
          .set({ substituteTeacherId: next, version: sql`${classSession.version} + 1` })
          .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, session.id), eq(classSession.version, input.version)))
          .returning({ version: classSession.version });
        if (updated.length !== 1) throw new Stale();
        const [change] = await sp
          .insert(scheduleChange)
          .values({
            tenantId: ctx.tenantId,
            branchId: session.branchId,
            classId: session.classId,
            classSessionId: session.id,
            kind: "substitute",
            previousTeacherId: session.substituteTeacherId,
            teacherId: next,
            startsAt: new Date(session.startsAt),
            endsAt: new Date(session.endsAt),
            roomId: s.loaded.roomId,
            reasonCode: input.reasonCode ?? null,
            reasonNote: input.reasonNote,
          })
          .returning({ id: scheduleChange.id });
        // A removal puts the lesson back on the list: read it after the write; an assignment, before.
        const leavePartId = next === null ? await leavePartOf(sp, session) : leaveBefore;
        await audit(sp, change.id, leavePartId);
        return { version: updated[0].version, changeId: change.id };
      }),
    );
  } catch (e) {
    if (e instanceof Stale) return fail("conflict.stale");
    return writeFailure(e);
  }
}

/**
 * Sets or changes the substitute of a lesson (AC2, AC3, AC5). `addBranch` adds the lesson's branch to a
 * teacher of another branch (needs rights on both branches). A clash needs an override reason from a role
 * in `schedule.clash_override_roles` (#100); unavailability and another level are warnings.
 */
export async function assignSubstitute(deps: Deps, ctx: PermissionContext, raw: unknown): Promise<Result<SubstituteSaved>> {
  authorize(ctx, "write", "substitutes", null, entity());
  const parsed = assignSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = { ...parsed.data, sessionId: parsed.data.sessionId.toLowerCase(), substituteTeacherId: parsed.data.substituteTeacherId.toLowerCase() };
  const { tx } = deps;
  const locked = await lockAndCheck(deps, ctx, input.sessionId, input.version);
  if (!locked.ok) return locked;
  const { session } = locked.data.loaded;
  if (input.substituteTeacherId === session.teacherId || input.substituteTeacherId === session.substituteTeacherId) {
    return fail("validation.invalid", { fields: { substituteTeacherId: "validation.invalid" } });
  }

  const [person] = await tx
    .select({ id: teacher.id, isActive: teacher.isActive, homeBranchId: teacher.homeBranchId, levels: teacher.levels })
    .from(teacher)
    .where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.id, input.substituteTeacherId)));
  if (!person || !person.isActive) return fail("classes.teacher_inactive", { fields: { substituteTeacherId: "classes.teacher_inactive" } });
  const [link] = rowsOf<Row>(
    await tx.execute(sql`
      select exists (select 1 from teacher_branch where tenant_id = ${ctx.tenantId}::uuid and teacher_id = ${person.id}::uuid and branch_id = ${session.branchId}::uuid) as at_branch`),
  );
  const needsBranch = link?.at_branch !== true;
  if (needsBranch) {
    const mayAdd = can(ctx, "write", "teachers", session.branchId) && can(ctx, "write", "teachers", person.homeBranchId);
    if (!input.addBranch) return fail("substitutes.not_at_branch", { details: { canAddBranch: mayAdd } });
    if (!mayAdd) return fail("substitutes.branch_not_allowed");
  }

  // Two managers handing one free teacher two overlapping lessons run one after the other.
  await lockTeacherAssignment(tx, ctx.tenantId, person.id);
  const draft: ClashDraft = {
    branchId: session.branchId,
    sessions: [{ key: session.id, startsAt: new Date(session.startsAt), endsAt: new Date(session.endsAt), teacherId: person.id, roomId: null }],
    excludeSessionIds: [session.id],
    kinds: ["teacher", "teacher_unavailable"],
  };
  const gate = await gateClashes(tx, ctx, { draft, plannedEndDate: null }, input.clashOverride);
  if (gate.failure) return gate.failure;

  const levelMismatch = levelMatch(session.courseLevel, person.levels) === "mismatch";
  let branchAdded = false;
  const written = await writeChange(
    deps,
    ctx,
    locked.data,
    person.id,
    input,
    async (sp) => {
      if (!needsBranch) return;
      const added = await addTeacherBranch({ tx: sp, request: deps.request }, ctx, { teacherId: person.id, branchId: session.branchId });
      // Rights were checked above: anything else is a bug, and rolls the savepoint back.
      if (!added.ok) throw new Error(`addTeacherBranch refused: ${added.error.code}`);
      branchAdded = added.data.added;
    },
    async (sp, changeId, leavePartId) => {
      await writeAudit(sp, {
        action: "substitute.assigned",
        entityType: "class_session",
        entityId: session.id,
        branchId: session.branchId,
        metadata: {
          teacherId: session.teacherId,
          substituteId: person.id,
          previousSubstituteId: session.substituteTeacherId,
          changeId,
          startsAt: session.startsAt,
          leavePartId,
          otherBranch: person.homeBranchId !== session.branchId,
          branchAdded,
          unsuggested: gate.warnings.length > 0 || gate.overridden.length > 0 || levelMismatch,
        },
        request: deps.request,
      });
      await auditClashOverride(sp, gate, { id: session.classId, branchId: session.branchId }, "substitute_assigned", deps.request);
    },
  );
  if (!written.ok) return written;
  return ok({ version: written.data.version, substituteTeacherId: person.id, changeId: written.data.changeId, clashWarnings: gate.warnings, branchAdded });
}

/** Removes the substitute of a lesson: the class teacher teaches it again (AC3). */
export async function removeSubstitute(deps: Deps, ctx: PermissionContext, raw: unknown): Promise<Result<SubstituteSaved>> {
  authorize(ctx, "write", "substitutes", null, entity());
  const parsed = removeSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = { ...parsed.data, sessionId: parsed.data.sessionId.toLowerCase() };
  const locked = await lockAndCheck(deps, ctx, input.sessionId, input.version);
  if (!locked.ok) return locked;
  const { session } = locked.data.loaded;
  const previous = session.substituteTeacherId;
  if (!previous) return fail("validation.invalid");
  const written = await writeChange(deps, ctx, locked.data, null, input, async () => {}, async (sp, changeId, leavePartId) => {
    await writeAudit(sp, {
      action: "substitute.removed",
      entityType: "class_session",
      entityId: session.id,
      branchId: session.branchId,
      metadata: { teacherId: session.teacherId, previousSubstituteId: previous, changeId, startsAt: session.startsAt, leavePartId },
      request: deps.request,
    });
  });
  if (!written.ok) return written;
  return ok({ version: written.data.version, substituteTeacherId: null, changeId: written.data.changeId, clashWarnings: [], branchAdded: false });
}

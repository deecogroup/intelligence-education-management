// Teacher weekly availability (issue #103, slice C; architecture.md "Migrated: teacher weekly
// availability"; defaults rows 12, 225, 243, 244). Rules:
// - Who: permission `teacher_availability`. A teacher reads and writes their own (the profile
//   linked to the login decides; another teacher's id is a ForbiddenError before anything else is
//   read); the owner, branch managers and HR write for teachers of their branches; accountants and
//   sales read. The week grid is not for teachers (403). The database checks the same again
//   (teacher_availability policies, app_can_write_availability).
// - A save is the whole week of one teacher at one branch from `validFrom` (never earlier than
//   today in the tenant zone): rows from that day on are replaced, earlier rows still valid end the
//   day before, history stays. A day off is a `day_off` row with no times.
// - AC2: a new range that overlaps, or lies closer than the travel buffer to, a range of the same
//   teacher at another branch is refused (409 availability.other_branch_clash). The other branch's
//   ranges come from app_teacher_availability_elsewhere() (the branch is hidden unless held). The
//   save takes an advisory lock per teacher, so two saves at two branches run one after the other.
// - AC4: sessions at the branch that the new week does not cover are listed (max 50, with the
//   total), never changed.
// - AC3 / AC5: the week grid of a branch shows available, busy (times only) and off.
// - One audit entry per save (availability.saved): date, counts and weekdays, never times.
import { and, asc, eq, gte, isNull, lt, ne, or, sql } from "drizzle-orm";
import { branch, classSession, schoolClass, teacher, teacherAvailability, teacherBranch, type Tx } from "@/db";
import { addDays, isoWeekday, localToUtc, toLocal } from "@/features/classes/plan";
import { availabilityProblem, type AvailabilityRow } from "@/features/clashes/rules";
import { parseDate, timetableWeek } from "@/features/teachers/week";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { allowedBranchIdsFor, authorize, ForbiddenError, type ForbiddenEntity, type PermissionAction, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings";
import { tenantToday } from "@/lib/tenancy/today";
import { z } from "zod";
import { effectiveRows, minutesOf, otherBranchClashes, rowsToDays, toRows, validateWeek, type DatedRow } from "./rules";
import {
  MAX_CONFLICTS_LISTED,
  MAX_GRID_TEACHERS,
  MAX_RANGES_PER_DAY,
  MAX_START_AHEAD_DAYS,
  type AvailabilityBranchScreen,
  type AvailabilityConflict,
  type AvailabilityDay,
  type AvailabilityGrid,
  type AvailabilityPlan,
  type AvailabilityPreview,
  type AvailabilitySaved,
  type ConflictList,
  type ElsewhereRow,
  type GridCell,
  type AvailabilityScreen,
  type TeacherAvailability,
  type TimeRange,
} from "./types";

export type AvailabilityDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

const RESOURCE = "teacher_availability" as const;
/** The revision of a teacher-branch pair without any row. */
const EMPTY_REVISION = "0:";
/** Upper bound on sessions read for the conflict check (one teacher at one branch, from today on). */
const CONFLICT_SCAN_LIMIT = 5000;

// ---------------------------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------------------------

const idSchema = z.uuid();
const rangeSchema = z.object({ start: z.string().max(5), end: z.string().max(5) }).strict();
const daySchema = z.discriminatedUnion("kind", [
  z.object({ weekday: z.number().int().min(1).max(7), kind: z.literal("available"), ranges: z.array(rangeSchema).max(MAX_RANGES_PER_DAY + 1) }).strict(),
  z.object({ weekday: z.number().int().min(1).max(7), kind: z.literal("day_off") }).strict(),
]);
const targetSchema = z.object({ teacherId: idSchema, branchId: idSchema }).strict();
const weekSchema = z
  .object({
    teacherId: idSchema,
    branchId: idSchema,
    validFrom: z.string().max(10),
    days: z.array(daySchema).max(14),
    revision: z.string().max(80).nullable(),
  })
  .strict();
const gridSchema = z.object({ branchId: idSchema, week: z.string().max(10).optional() }).strict();

function invalid(error: { issues: { path: PropertyKey[] }[] }) {
  const fields: Record<string, ErrorCode> = {};
  for (const i of error.issues) {
    const key = i.path.map(String).join(".");
    if (key && !fields[key]) fields[key] = "validation.invalid";
  }
  return fail("validation.invalid", { fields });
}

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const entityOf = (teacherId?: string): ForbiddenEntity => (teacherId ? { type: "teacher", id: teacherId } : { type: "tenant", id: null });

function refuse(ctx: PermissionContext, action: PermissionAction, branchId: string | null, reason: "role" | "branch" | "own", teacherId?: string) {
  return new ForbiddenError({ ctx, action, resource: RESOURCE, branchId, reason, entity: entityOf(teacherId) });
}

// ---------------------------------------------------------------------------------------------
// Shared lookups
// ---------------------------------------------------------------------------------------------

/** The teacher profile linked to the signed-in login, if any. */
export async function ownTeacherId(tx: Tx): Promise<string | null> {
  const [row] = await tx.select({ id: teacher.id }).from(teacher).where(sql`${teacher.id} = app_current_teacher_id()`);
  return row?.id ?? null;
}

/**
 * Authorizes `action` on one teacher at one branch (the permission map, then "own" for the teacher
 * role) and checks the teacher teaches at the branch (and, to write, is active). Null when the
 * teacher is unknown, inactive (writes) or not at the branch: a 404.
 */
async function resolveTarget(
  tx: Tx,
  ctx: PermissionContext,
  action: PermissionAction,
  target: { teacherId: string; branchId: string },
): Promise<{ id: string; fullName: string } | null> {
  authorize(ctx, action, RESOURCE, target.branchId, { entity: entityOf(target.teacherId), ownRows: true });
  if (ctx.role === "teacher" && (await ownTeacherId(tx)) !== target.teacherId) throw refuse(ctx, action, target.branchId, "own", target.teacherId);
  const [row] = await tx
    .select({ id: teacher.id, fullName: teacher.fullName, isActive: teacher.isActive })
    .from(teacher)
    .innerJoin(teacherBranch, and(eq(teacherBranch.tenantId, teacher.tenantId), eq(teacherBranch.teacherId, teacher.id)))
    .where(and(eq(teacher.id, target.teacherId), eq(teacherBranch.branchId, target.branchId)));
  if (!row || (action === "write" && !row.isActive)) return null;
  return { id: row.id, fullName: row.fullName };
}

type StoredRow = typeof teacherAvailability.$inferSelect;

async function loadRows(tx: Tx, teacherId: string, branchId: string): Promise<StoredRow[]> {
  return tx
    .select()
    .from(teacherAvailability)
    .where(and(eq(teacherAvailability.teacherId, teacherId), eq(teacherAvailability.branchId, branchId)))
    .orderBy(asc(teacherAvailability.validFrom), asc(teacherAvailability.weekday), asc(teacherAvailability.startTime));
}

/** Row count and latest change of the teacher-branch rows, microsecond exact. */
async function revisionOf(tx: Tx, teacherId: string, branchId: string): Promise<string> {
  const [r] = (await tx.execute(sql`
    select count(*)::int as n,
           to_char(max(greatest(updated_at, created_at)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as latest
      from teacher_availability where teacher_id = ${teacherId}::uuid and branch_id = ${branchId}::uuid`)) as unknown as { n: number; latest: string | null }[];
  return r && r.n > 0 ? `${r.n}:${r.latest ?? ""}` : EMPTY_REVISION;
}

const toDated = (r: StoredRow): DatedRow => ({
  weekday: r.weekday,
  kind: r.kind,
  startTime: r.startTime,
  endTime: r.endTime,
  validFrom: r.validFrom,
  validTo: r.validTo,
});

/**
 * The plan in force on `date`: every row valid that day (seeded or imported data may give the
 * rows of one week different start days), with the latest start and the earliest end among them.
 */
function planAt(rows: readonly DatedRow[], date: string): AvailabilityPlan | null {
  const valid = rows.filter((r) => r.validFrom <= date && (r.validTo === null || r.validTo >= date));
  if (valid.length === 0) return null;
  const ends = valid.flatMap((r) => (r.validTo === null ? [] : [r.validTo]));
  return {
    validFrom: valid.reduce((latest, r) => (r.validFrom > latest ? r.validFrom : latest), valid[0].validFrom),
    validTo: ends.length ? ends.reduce((first, d) => (d < first ? d : first)) : null,
    days: rowsToDays(valid),
  };
}

async function elsewhereRows(tx: Tx, teacherId: string, branchId: string, from: string): Promise<ElsewhereRow[]> {
  const rows = (await tx.execute(sql`
    select branch_id::text as "branchId", weekday::int as "weekday", to_char(start_time, 'HH24:MI') as "startTime",
           to_char(end_time, 'HH24:MI') as "endTime", valid_from::text as "validFrom", valid_to::text as "validTo"
      from app_teacher_availability_elsewhere(${teacherId}::uuid, ${branchId}::uuid, ${from}::date)`)) as unknown as ElsewhereRow[];
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

/** A teacher's plans at one branch: the one valid today and the planned ones (AC1, AC3). */
export async function getAvailability(
  deps: AvailabilityDeps,
  ctx: PermissionContext,
  raw: unknown,
  /** The tenant's today and travel buffer when the caller already read them (the screen reads them once for all branches). */
  shared?: { today: string; travelBufferMinutes: number },
): Promise<Result<TeacherAvailability>> {
  const { tx } = deps;
  const parsed = targetSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const target = parsed.data;
  if (!(await resolveTarget(tx, ctx, "read", target))) return fail("not_found");
  const today = shared?.today ?? (await tenantToday(deps, ctx.tenantId)).today;
  const [rows, revision, travelBufferMinutes] = await Promise.all([
    loadRows(tx, target.teacherId, target.branchId),
    revisionOf(tx, target.teacherId, target.branchId),
    shared ? shared.travelBufferMinutes : getTenantSettings(tx, ["schedule.travel_buffer_minutes"]).then((x) => x["schedule.travel_buffer_minutes"]),
  ]);
  const dated = rows.map(toDated);
  const starts = [...new Set(dated.filter((r) => r.validFrom > today).map((r) => r.validFrom))].sort();
  return ok({
    teacherId: target.teacherId,
    branchId: target.branchId,
    current: planAt(dated, today),
    upcoming: starts.flatMap((d) => planAt(dated, d) ?? []),
    revision,
    travelBufferMinutes,
    today,
  });
}

/**
 * The editor screen of one teacher: the branches the caller reads (the caller's own branches the
 * teacher teaches at) with their plans, and where the caller may change them. A teacher gets
 * themself only.
 */
export async function getAvailabilityScreen(deps: AvailabilityDeps, ctx: PermissionContext, raw: { teacherId: string }): Promise<Result<AvailabilityScreen>> {
  const { tx } = deps;
  const parsed = z.object({ teacherId: idSchema }).safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { teacherId } = parsed.data;
  authorize(ctx, "read", RESOURCE, null, { entity: entityOf(teacherId), ownRows: true });
  if (ctx.role === "teacher" && (await ownTeacherId(tx)) !== teacherId) throw refuse(ctx, "read", null, "own", teacherId);
  const [t] = await tx.select({ id: teacher.id, fullName: teacher.fullName }).from(teacher).where(eq(teacher.id, teacherId));
  if (!t) return fail("not_found");
  const readable = new Set(allowedBranchIdsFor(ctx, "read", RESOURCE));
  const writable = new Set(allowedBranchIdsFor(ctx, "write", RESOURCE));
  const links = await tx
    .select({ branchId: teacherBranch.branchId, name: branch.name, code: branch.code })
    .from(teacherBranch)
    .innerJoin(branch, and(eq(branch.tenantId, teacherBranch.tenantId), eq(branch.id, teacherBranch.branchId)))
    .where(eq(teacherBranch.teacherId, teacherId))
    .orderBy(asc(branch.code));
  const shown = links.filter((l) => readable.has(l.branchId));
  if (shown.length === 0) return fail("not_found");
  const branches: AvailabilityBranchScreen[] = [];
  const { today, timeZone } = await tenantToday(deps, ctx.tenantId);
  const settings = await getTenantSettings(tx, ["schedule.travel_buffer_minutes"]);
  const shared = { today, travelBufferMinutes: settings["schedule.travel_buffer_minutes"] };
  for (const l of shown) {
    const a = await getAvailability(deps, ctx, { teacherId, branchId: l.branchId }, shared);
    if (!a.ok) return a;
    branches.push({ branchId: l.branchId, branchName: l.name, writable: writable.has(l.branchId), availability: a.data });
  }
  return ok({ teacher: { id: t.id, fullName: t.fullName }, branches, today, timeZone });
}

// ---------------------------------------------------------------------------------------------
// Conflicting sessions (AC4)
// ---------------------------------------------------------------------------------------------

/**
 * The teacher's sessions at the branch from `from` on (not cancelled, the teacher being the
 * effective teacher) that `rows` do not cover, by start; at most MAX_CONFLICTS_LISTED listed.
 */
async function conflictsFor(tx: Tx, ctx: PermissionContext, p: { teacherId: string; branchId: string; from: Date; rows: readonly AvailabilityRow[]; timeZone: string }): Promise<ConflictList> {
  const sessions = await tx
    .select({
      id: classSession.id,
      classId: classSession.classId,
      classCode: schoolClass.code,
      className: schoolClass.name,
      startsAt: classSession.startsAt,
      endsAt: classSession.endsAt,
    })
    .from(classSession)
    .innerJoin(schoolClass, and(eq(schoolClass.tenantId, classSession.tenantId), eq(schoolClass.id, classSession.classId)))
    .where(
      and(
        eq(classSession.tenantId, ctx.tenantId),
        eq(classSession.branchId, p.branchId),
        ne(classSession.status, "cancelled"),
        gte(classSession.startsAt, p.from),
        or(eq(classSession.substituteTeacherId, p.teacherId), and(isNull(classSession.substituteTeacherId), eq(classSession.teacherId, p.teacherId))),
      ),
    )
    .orderBy(asc(classSession.startsAt), asc(classSession.id))
    .limit(CONFLICT_SCAN_LIMIT);
  const found: AvailabilityConflict[] = [];
  for (const s of sessions) {
    const start = toLocal(s.startsAt, p.timeZone);
    const end = toLocal(s.endsAt, p.timeZone);
    const reason = availabilityProblem(p.rows, { date: start.date, weekday: start.weekday, startTime: start.time, endTime: end.date === start.date ? end.time : "23:59" });
    if (reason)
      found.push({
        classSessionId: s.id,
        classId: s.classId,
        classCode: s.classCode,
        className: s.className,
        startsAt: s.startsAt.toISOString(),
        endsAt: s.endsAt.toISOString(),
        date: start.date,
        reason,
      });
  }
  return { conflicts: found.slice(0, MAX_CONFLICTS_LISTED), conflictTotal: found.length };
}

const asAvailabilityRows = (rows: readonly DatedRow[]): AvailabilityRow[] => rows.map((r) => ({ ...r }));

// ---------------------------------------------------------------------------------------------
// Preview and save
// ---------------------------------------------------------------------------------------------

type Prepared = {
  input: z.infer<typeof weekSchema>;
  days: AvailabilityDay[];
  teacherName: string;
  today: string;
  timeZone: string;
  now: Date;
};

/** Steps 1-3 of the contract: parse, authorize, validate the week and the date, find the teacher. */
async function prepare(deps: AvailabilityDeps, ctx: PermissionContext, raw: unknown): Promise<Result<Prepared>> {
  const parsed = weekSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const target = await resolveTarget(deps.tx, ctx, "write", input);
  if (!target) return fail("not_found");
  const days = input.days as AvailabilityDay[];
  const problem = validateWeek(days);
  if (problem) return fail(problem.code, { fields: { [problem.field]: problem.code } });
  const { today, timeZone } = await tenantToday(deps, ctx.tenantId);
  const date = parseDate(input.validFrom);
  if (!date || date < today || date > addDays(today, MAX_START_AHEAD_DAYS)) return fail("validation.invalid", { fields: { validFrom: "validation.invalid" } });
  return ok({ input, days, teacherName: target.fullName, today, timeZone, now: deps.now?.() ?? new Date() });
}

/** AC2 and AC4 against what is stored now; nothing is written. */
async function check(deps: AvailabilityDeps, ctx: PermissionContext, p: Prepared, existing: readonly DatedRow[]) {
  const { tx } = deps;
  const { input } = p;
  const settings = await getTenantSettings(tx, ["schedule.travel_buffer_minutes"]);
  const buffer = settings["schedule.travel_buffer_minutes"];
  let elsewhere: ElsewhereRow[];
  try {
    elsewhere = await elsewhereRows(tx, input.teacherId, input.branchId, input.validFrom);
  } catch (e) {
    const c = pgError(e);
    if (c.code === "42501") throw refuse(ctx, "write", input.branchId, "role", input.teacherId);
    throw e;
  }
  const clashes = otherBranchClashes(p.days, input.validFrom, elsewhere, buffer);
  const rows = effectiveRows(existing, input.validFrom, addDays(input.validFrom, -1), p.days);
  const startOfDay = localToUtc(input.validFrom, "00:00", p.timeZone);
  const conflicts = await conflictsFor(tx, ctx, {
    teacherId: input.teacherId,
    branchId: input.branchId,
    from: startOfDay > p.now ? startOfDay : p.now,
    rows: asAvailabilityRows(rows),
    timeZone: p.timeZone,
  });
  return { buffer, clashes, conflicts, rows };
}

/** What saving would do: the clashes with other branches (AC2) and the sessions left uncovered (AC4). No write, no lock, no audit. */
export async function previewAvailability(deps: AvailabilityDeps, ctx: PermissionContext, raw: unknown): Promise<Result<AvailabilityPreview>> {
  const prepared = await prepare(deps, ctx, raw);
  if (!prepared.ok) return prepared;
  const existing = (await loadRows(deps.tx, prepared.data.input.teacherId, prepared.data.input.branchId)).map(toDated);
  const { clashes, conflicts } = await check(deps, ctx, prepared.data, existing);
  return ok({ otherBranch: clashes, ...conflicts });
}

/**
 * Saves the week from `validFrom` (AC1, AC2, AC4). Steps: parse, authorize, validate; lock the
 * teacher; check the revision (409 stale), the other branches (409 clash); replace and end rows;
 * list the sessions left uncovered; audit. All in the caller's transaction.
 */
export async function saveAvailabilityWeek(deps: AvailabilityDeps, ctx: PermissionContext, raw: unknown): Promise<Result<AvailabilitySaved>> {
  const { tx } = deps;
  const prepared = await prepare(deps, ctx, raw);
  if (!prepared.ok) return prepared;
  const p = prepared.data;
  const { input } = p;
  // Two saves for one teacher (at two branches) run one after the other; the lock is held to commit.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`availability:${ctx.tenantId}:${input.teacherId}`}, 0))`);
  const stored = await loadRows(tx, input.teacherId, input.branchId);
  if ((input.revision ?? EMPTY_REVISION) !== (await revisionOf(tx, input.teacherId, input.branchId))) return fail("availability.stale");
  const existing = stored.map(toDated);
  const checked = await check(deps, ctx, p, existing);
  if (checked.clashes.length > 0) return fail("availability.other_branch_clash", { details: { clashes: checked.clashes, travelBufferMinutes: checked.buffer } });

  const where = and(eq(teacherAvailability.teacherId, input.teacherId), eq(teacherAvailability.branchId, input.branchId));
  const replaced = await tx.delete(teacherAvailability).where(and(where, gte(teacherAvailability.validFrom, input.validFrom))).returning({ id: teacherAvailability.id });
  const ended = await tx
    .update(teacherAvailability)
    .set({ validTo: addDays(input.validFrom, -1), version: sql`${teacherAvailability.version} + 1` })
    .where(and(where, lt(teacherAvailability.validFrom, input.validFrom), or(isNull(teacherAvailability.validTo), gte(teacherAvailability.validTo, input.validFrom))))
    .returning({ id: teacherAvailability.id });
  const newRows = toRows(p.days);
  if (newRows.length > 0) {
    await tx.insert(teacherAvailability).values(
      newRows.map((r) => ({
        tenantId: ctx.tenantId,
        teacherId: input.teacherId,
        branchId: input.branchId,
        weekday: r.weekday,
        kind: r.kind,
        startTime: r.startTime,
        endTime: r.endTime,
        validFrom: input.validFrom,
      })),
    );
  }
  await writeAudit(tx, {
    action: "availability.saved",
    entityType: "teacher",
    entityId: input.teacherId,
    branchId: input.branchId,
    metadata: {
      validFrom: input.validFrom,
      rangeCount: newRows.filter((r) => r.kind === "available").length,
      dayOffWeekdays: p.days.filter((d) => d.kind === "day_off").map((d) => d.weekday).sort(),
      endedCount: ended.length,
      replacedCount: replaced.length,
      conflictCount: checked.conflicts.conflictTotal,
    },
    request: deps.request,
  });
  return ok({ revision: await revisionOf(tx, input.teacherId, input.branchId), ...checked.conflicts });
}

// ---------------------------------------------------------------------------------------------
// Week grid (AC3, AC5)
// ---------------------------------------------------------------------------------------------

const hhmm = (t: string) => t.slice(0, 5);

/**
 * One branch, one week: the active teachers of the branch with, per day, available ranges, off and
 * busy (times only, from any branch). Teachers get a ForbiddenError (their own week is the editor).
 */
export async function getAvailabilityGrid(deps: AvailabilityDeps, ctx: PermissionContext, raw: unknown): Promise<Result<AvailabilityGrid>> {
  const { tx } = deps;
  const parsed = gridSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { branchId } = parsed.data;
  authorize(ctx, "read", RESOURCE, branchId, { entity: { type: "branch", id: branchId } });
  const { timeZone } = await tenantToday(deps, ctx.tenantId);
  const week = timetableWeek(parsed.data.week, timeZone, deps.now?.() ?? new Date());
  const people = await tx
    .select({ id: teacher.id, fullName: teacher.fullName })
    .from(teacherBranch)
    .innerJoin(teacher, and(eq(teacher.tenantId, teacherBranch.tenantId), eq(teacher.id, teacherBranch.teacherId)))
    .where(and(eq(teacherBranch.branchId, branchId), eq(teacher.isActive, true)))
    .orderBy(sql`lower(${teacher.fullName})`, asc(teacher.id))
    .limit(MAX_GRID_TEACHERS + 1);
  const truncated = people.length > MAX_GRID_TEACHERS;
  const shown = people.slice(0, MAX_GRID_TEACHERS);
  const settings = await getTenantSettings(tx, ["schedule.travel_buffer_minutes"]);
  const empty: AvailabilityGrid = { branchId, weekStart: week.start, days: week.days, teachers: [], travelBufferMinutes: settings["schedule.travel_buffer_minutes"], truncated };
  if (shown.length === 0) return ok(empty);
  const ids = shown.map((t) => t.id);
  const idArray = sql`array[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`;

  const [avail, busyRows] = await Promise.all([
    tx
      .select()
      .from(teacherAvailability)
      .where(and(eq(teacherAvailability.branchId, branchId), sql`${teacherAvailability.teacherId} = any(${idArray})`, lt(teacherAvailability.validFrom, addDays(week.end, 1)), or(isNull(teacherAvailability.validTo), gte(teacherAvailability.validTo, week.start)))),
    // Everything is reduced to "busy": no class, room, branch or kind leaves this statement's result;
    // replaced sessions (a substitute teaches) and cancelled ones do not occupy the teacher.
    tx.execute(sql`
      select t.id::text as "teacherId",
             (extract(epoch from x.starts_at) * 1000)::float8 as "startMs",
             (extract(epoch from x.ends_at) * 1000)::float8 as "endMs"
        from unnest(${idArray}) as t(id)
        cross join lateral app_teacher_timetable(t.id, ${week.from.toISOString()}::timestamptz, ${week.to.toISOString()}::timestamptz) x
       where x.kind <> 'replaced' and x.status is distinct from 'cancelled'`) as unknown as Promise<{ teacherId: string; startMs: number; endMs: number }[]>,
  ]);
  const availBy = new Map<string, StoredRow[]>();
  for (const r of avail) availBy.set(r.teacherId, [...(availBy.get(r.teacherId) ?? []), r]);
  const busyBy = new Map<string, { startMs: number; endMs: number }[]>();
  for (const b of busyRows) busyBy.set(b.teacherId, [...(busyBy.get(b.teacherId) ?? []), b]);

  const teachers = shown.map((t) => {
    const rows = availBy.get(t.id) ?? [];
    const cells: GridCell[] = week.days.map((date) => {
      const weekday = isoWeekday(date);
      const valid = rows.filter((r) => r.weekday === weekday && r.validFrom <= date && (r.validTo === null || r.validTo >= date));
      const dayStart = localToUtc(date, "00:00", timeZone).getTime();
      const dayEnd = localToUtc(addDays(date, 1), "00:00", timeZone).getTime();
      const busy: TimeRange[] = [];
      for (const b of busyBy.get(t.id) ?? []) {
        const s = Math.max(b.startMs, dayStart);
        const e = Math.min(b.endMs, dayEnd);
        if (s >= e) continue;
        busy.push({ start: toLocal(new Date(s), timeZone).time, end: e === dayEnd ? "24:00" : toLocal(new Date(e), timeZone).time });
      }
      busy.sort((a, b) => minutesOf(a.start) - minutesOf(b.start) || minutesOf(a.end) - minutesOf(b.end));
      return {
        date,
        off: valid.some((r) => r.kind === "day_off"),
        available: valid
          .filter((r) => r.kind === "available" && r.startTime !== null && r.endTime !== null)
          .map((r) => ({ start: hhmm(r.startTime!), end: hhmm(r.endTime!) }))
          .sort((a, b) => minutesOf(a.start) - minutesOf(b.start)),
        busy,
      };
    });
    return { teacherId: t.id, fullName: t.fullName, hasAvailability: rows.length > 0, cells };
  });
  return ok({ ...empty, teachers });
}

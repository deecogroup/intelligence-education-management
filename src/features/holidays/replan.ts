// Closure re-plan (issue #102, defaults rows 20, 28, 253 and 254). When a closure (a holiday of the
// whole center or of a branch) is added or widened after sessions were generated, the untaught
// sessions on the closed days are cancelled (reason `center_closed`) and each gets a replacement
// after the class's last session, following the weekly pattern (`replacementSlot`, #101). A
// replacement that clashes is still created and flagged (`clash_flagged_at`) for manual fixing.
// A removed or shortened closure never changes sessions by itself: the restore (AC4) offers to put
// them back. Contract: docs/specs/architecture.md section 4 "Migrated: closure re-plan".
// - Who: the owner (center-wide closures), a branch manager (their branches' closures); HR,
//   accountant, sales and teacher are refused (403, audited). Each class also needs `write classes`.
// - One transaction per confirm (batches of at most 200 sessions); lock order: the holiday, the
//   classes by id, then the sessions by id. A double confirm skips every session and writes nothing.
// - The write steps are #101's (`writeCancel`, `writeAddedSession`, `writeMove`): session, then its
//   schedule_change row, then its entry; the summary entry `holiday.sessions_replanned` / `_restored`.
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, lte, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { classPattern, classSession, holiday, schoolClass, scheduleChange, type ClassSessionStatus, type Tx } from "@/db";
import { checkClashes, checkClashesMany } from "@/features/clashes/service";
import type { Clash, ClashDraft } from "@/features/clashes/types";
import { addDays, localToUtc, toLocal, type Closure, type PlanSlot } from "@/features/classes/plan";
import { relinkClassLessons } from "@/features/classes/lessons";
import { listSessionGuests, settleSessionGuests } from "@/features/classes/session-guests";
import {
  addedAuditEntry,
  addedChangeRow,
  cancelAuditEntry,
  cancelChangeRow,
  loadClassAndSession,
  updatePlannedEnd,
  writeAddedSession,
  writeCancel,
  writeMove,
  type ClassRow,
} from "@/features/classes/session-changes";
import { auditClashOverride, gateClashes, guardFailure, tenantTimeZone, type ClassDeps } from "@/features/classes/service";
import { CLASH_OVERRIDE_REASON_CODES, findAuditEntries, writeAudit, writeAuditMany, type AuditEntry, type AuditRequest, type SessionFlagProblem } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { clashesByKey, closedOn, planReplacements, problemsOf } from "./replan-plan";
import {
  MAX_REPLAN_BATCH,
  needsFlag,
  type ClosureReplanPreview,
  type ClosureReplanResult,
  type ClosureRestorePreview,
  type ClosureRestoreResult,
  type SkipReason,
} from "./replan-types";

const iso = (d: Date) => d.toISOString();
const entity = (id?: string) => ({ entity: { type: "holiday" as const, id } });
const classEntity = (id?: string) => ({ entity: { type: "class" as const, id } });
const scopeOf = (branchId: string | null) => (branchId === null ? ("center" as const) : ("branch" as const));

/** Throws ForbiddenError (403, audited) unless the user may write a closure of this scope. */
function authorizeScope(ctx: PermissionContext, branchId: string | null, id?: string) {
  if (branchId === null) authorize(ctx, "write", "center_holidays", null, entity(id));
  else authorize(ctx, "write", "holidays", branchId, entity(id));
}

const invalid = () => fail("validation.invalid");
const dateSchema = z.iso.date();
const ids = (max: number) =>
  z
    .array(z.uuid())
    .min(1)
    .max(max)
    .refine((a) => new Set(a.map((x) => x.toLowerCase())).size === a.length);

const previewSchema = z.strictObject({ holidayId: z.uuid() });
const confirmSchema = z.strictObject({ holidayId: z.uuid(), version: z.number().int().min(1), sessionIds: ids(MAX_REPLAN_BATCH) });
const restorePreviewSchema = z.strictObject({
  branchId: z.uuid().nullable(),
  startDate: dateSchema,
  endDate: dateSchema,
  ignoreHolidayId: z.uuid().optional(),
});
const restoreConfirmSchema = z.strictObject({
  holidayId: z.uuid(),
  branchId: z.uuid().nullable(),
  startDate: dateSchema,
  endDate: dateSchema,
  cancelledSessionIds: ids(MAX_REPLAN_BATCH),
});
const clearSchema = z.strictObject({
  id: z.uuid(),
  version: z.number().int().min(1),
  clashOverride: z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish(),
});

// -------------------------------------------------------------------------------------------
// Reads

type Scope = { branchId: string | null; startDate: string; endDate: string };
type Bounds = { timeZone: string; from: Date; to: Date };

async function boundsOf(tx: Tx, ctx: PermissionContext, scope: Scope): Promise<Bounds> {
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  return { timeZone, from: localToUtc(scope.startDate, "00:00", timeZone), to: localToUtc(addDays(scope.endDate, 1), "00:00", timeZone) };
}

const noAttendance = sql`not exists (select 1 from attendance a where a.tenant_id = ${classSession.tenantId} and a.class_session_id = ${classSession.id})`;
const hasAttendance = sql<boolean>`exists (select 1 from attendance a where a.tenant_id = ${classSession.tenantId} and a.class_session_id = ${classSession.id})`;
const LIVE: ClassSessionStatus[] = ["scheduled", "moved"];

/** Affected sessions (row 253): untaught, no attendance, live status, local date in the range, class planned or open. */
const affectedWhere = (ctx: PermissionContext, scope: Scope, b: Bounds, only?: readonly string[]) =>
  and(
    eq(classSession.tenantId, ctx.tenantId),
    inArray(classSession.status, LIVE),
    gte(classSession.startsAt, b.from),
    lt(classSession.startsAt, b.to),
    scope.branchId ? eq(classSession.branchId, scope.branchId) : undefined,
    inArray(schoolClass.status, ["planned", "open"]),
    noAttendance,
    only ? inArray(classSession.id, [...only]) : undefined,
  );

async function countAffected(tx: Tx, ctx: PermissionContext, scope: Scope, b: Bounds): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(classSession)
    .innerJoin(schoolClass, and(eq(schoolClass.tenantId, classSession.tenantId), eq(schoolClass.id, classSession.classId)))
    .where(affectedWhere(ctx, scope, b));
  return r?.n ?? 0;
}

type PlanData = { slots: Map<string, PlanSlot[]>; closures: Closure[]; sessions: Map<string, { id: string; startsAt: Date; status: string; sequenceNo: number }[]> };
/** Patterns, closures and every session of the classes: one statement each, whatever the class count. */
async function planData(tx: Tx, ctx: PermissionContext, classIds: readonly string[], ignoreHolidayId?: string): Promise<PlanData> {
  const [patterns, closureRows, sessions] = await Promise.all([
    classIds.length
      ? tx
          .select({ classId: classPattern.classId, weekday: classPattern.weekday, startTime: classPattern.startTime, endTime: classPattern.endTime, timeZone: classPattern.timeZone })
          .from(classPattern)
          .where(and(eq(classPattern.tenantId, ctx.tenantId), inArray(classPattern.classId, [...classIds])))
      : [],
    tx.select({ id: holiday.id, branchId: holiday.branchId, startDate: holiday.startDate, endDate: holiday.endDate }).from(holiday).where(eq(holiday.tenantId, ctx.tenantId)),
    classIds.length
      ? tx
          .select({ id: classSession.id, classId: classSession.classId, startsAt: classSession.startsAt, status: classSession.status, sequenceNo: classSession.sequenceNo })
          .from(classSession)
          .where(and(eq(classSession.tenantId, ctx.tenantId), inArray(classSession.classId, [...classIds])))
      : [],
  ]);
  const slots = new Map<string, PlanSlot[]>();
  for (const p of patterns) slots.set(p.classId, [...(slots.get(p.classId) ?? []), { weekday: p.weekday, startTime: p.startTime, endTime: p.endTime, timeZone: p.timeZone }]);
  const bySession = new Map<string, PlanData["sessions"] extends Map<string, infer V> ? V : never>();
  for (const s of sessions) bySession.set(s.classId, [...(bySession.get(s.classId) ?? []), s]);
  return { slots, closures: closureRows.filter((c) => c.id !== ignoreHolidayId), sessions: bySession };
}

// -------------------------------------------------------------------------------------------
// Replan: preview

type AffectedRow = {
  id: string;
  classId: string;
  branchId: string;
  sequenceNo: number;
  startsAt: Date;
  endsAt: Date;
  status: ClassSessionStatus;
  classCode: string;
  className: string;
  plannedEndDate: string | null;
  teacherId: string | null;
  roomId: string | null;
  maxStudents: number;
};

const affectedColumns = {
  id: classSession.id,
  classId: classSession.classId,
  branchId: classSession.branchId,
  sequenceNo: classSession.sequenceNo,
  startsAt: classSession.startsAt,
  endsAt: classSession.endsAt,
  status: classSession.status,
  classCode: schoolClass.code,
  className: schoolClass.name,
  plannedEndDate: schoolClass.plannedEndDate,
  teacherId: schoolClass.teacherId,
  roomId: schoolClass.roomId,
  maxStudents: schoolClass.maxStudents,
};

type ClassInput = { id: string; branchId: string; teacherId: string | null; roomId: string | null; maxStudents: number };
type Proposal = { id: string; slot: { startsAt: Date; endsAt: Date } | null; problems: SessionFlagProblem[] };
/** One class's affected sessions with their replacement slots and the clash draft that checks them (#454: drafts are checked together). */
type Planned = { c: ClassInput; affected: { id: string; startsAt: Date }[]; plan: { id: string; slot: { startsAt: Date; endsAt: Date } | null }[]; draft: ClashDraft | null };

function planClass(c: ClassInput, affected: { id: string; startsAt: Date }[], data: PlanData): Planned {
  const plan = planReplacements({ affected, all: data.sessions.get(c.id) ?? [], slots: data.slots.get(c.id) ?? [], branchId: c.branchId, closures: data.closures });
  const placed = plan.flatMap((p) => (p.slot ? [{ key: p.id, startsAt: p.slot.startsAt, endsAt: p.slot.endsAt, teacherId: c.teacherId, roomId: c.roomId }] : []));
  const draft: ClashDraft | null =
    placed.length > 0 ? { branchId: c.branchId, classId: c.id, sessions: placed, excludeSessionIds: affected.map((a) => a.id), maxStudents: c.maxStudents } : null;
  return { c, affected, plan, draft };
}

/**
 * The replacements of several classes with the problems of each: one batched clash check for all of
 * them, however many classes. `hidden`: replacement session id -> index (in `planned`) of its class,
 * for a caller that wrote them first; a class then sees only those of the classes before it.
 */
async function proposeMany(tx: Tx, ctx: PermissionContext, planned: readonly Planned[], hidden?: ReadonlyMap<string, number>): Promise<Proposal[][]> {
  const draftIndex = new Map<number, number>();
  const drafts: ClashDraft[] = [];
  planned.forEach((p, i) => {
    if (!p.draft) return;
    draftIndex.set(i, drafts.length);
    drafts.push(p.draft);
  });
  const hiddenFrom = hidden && new Map([...hidden].flatMap(([id, i]) => (draftIndex.has(i) ? [[id, draftIndex.get(i)!] as const] : [])));
  const reports = await checkClashesMany(tx, ctx, drafts, { hiddenFrom });
  return planned.map((p, i) => {
    const by = draftIndex.has(i) ? clashesByKey(reports[draftIndex.get(i)!].clashes) : new Map<string, Clash[]>();
    return p.plan.map((q) => ({ ...q, problems: q.slot ? problemsOf(by.get(q.id) ?? [], { hasRoom: p.c.roomId !== null, hasTeacher: p.c.teacherId !== null }) : [] }));
  });
}

/**
 * What a confirm would write (read only, AC1): the first 200 affected sessions by class code then
 * start with each replacement date and its clash problems, and the taught or attended sessions on
 * the closed days that stay. Per-class checks do not see each other's replacements; the confirm does.
 */
export async function previewClosureReplan(tx: Tx, ctx: PermissionContext, raw: unknown, now: Date = new Date()): Promise<Result<ClosureReplanPreview>> {
  const parsed = previewSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const [h] = await tx
    .select()
    .from(holiday)
    .where(and(eq(holiday.tenantId, ctx.tenantId), eq(holiday.id, parsed.data.holidayId.toLowerCase())));
  if (!h) return fail("not_found");
  authorizeScope(ctx, h.branchId, h.id);
  const scope: Scope = { branchId: h.branchId, startDate: h.startDate, endDate: h.endDate };
  const b = await boundsOf(tx, ctx, scope);
  const total = await countAffected(tx, ctx, scope, b);
  const rows: AffectedRow[] = await tx
    .select(affectedColumns)
    .from(classSession)
    .innerJoin(schoolClass, and(eq(schoolClass.tenantId, classSession.tenantId), eq(schoolClass.id, classSession.classId)))
    .where(affectedWhere(ctx, scope, b))
    .orderBy(asc(schoolClass.code), asc(schoolClass.id), asc(classSession.startsAt), asc(classSession.id))
    .limit(MAX_REPLAN_BATCH);
  const base = { holidayId: h.id, holidayVersion: h.version, scope: scopeOf(h.branchId), branchId: h.branchId, startDate: h.startDate, endDate: h.endDate, timeZone: b.timeZone, total };
  if (rows.length === 0) return ok({ ...base, classes: [] });

  const classIds = [...new Set(rows.map((r) => r.classId))];
  const [data, keptRows] = await Promise.all([
    planData(tx, ctx, classIds),
    tx
      .select({ id: classSession.id, classId: classSession.classId, startsAt: classSession.startsAt, status: classSession.status, attended: hasAttendance })
      .from(classSession)
      .where(
        and(
          eq(classSession.tenantId, ctx.tenantId),
          inArray(classSession.classId, classIds),
          inArray(classSession.status, [...LIVE, "taught"]),
          gte(classSession.startsAt, b.from),
          lt(classSession.startsAt, b.to),
          or(eq(classSession.status, "taught"), hasAttendance),
        ),
      )
      .orderBy(asc(classSession.startsAt)),
  ]);
  const classes: ClosureReplanPreview["classes"] = [];
  const mineOf = classIds.map((classId) => rows.filter((r) => r.classId === classId));
  const planned = mineOf.map((mine) => {
    const first = mine[0];
    return planClass({ id: first.classId, branchId: first.branchId, teacherId: first.teacherId, roomId: first.roomId, maxStudents: first.maxStudents }, mine, data);
  });
  const proposed = await proposeMany(tx, ctx, planned);
  classIds.forEach((classId, i) => {
    const mine = mineOf[i];
    const first = mine[0];
    const proposals = proposed[i];
    const byId = new Map(proposals.map((p) => [p.id, p]));
    const batch = new Set(mine.map((m) => m.id));
    const stands = (data.sessions.get(classId) ?? []).filter((s) => s.status !== "cancelled" && !batch.has(s.id)).map((s) => s.startsAt);
    const ends = [...stands, ...proposals.flatMap((p) => (p.slot ? [p.slot.startsAt] : []))];
    const last = ends.reduce<Date | null>((m, d) => (!m || d.getTime() > m.getTime() ? d : m), null);
    classes.push({
      classId,
      classCode: first.classCode,
      className: first.className,
      branchId: first.branchId,
      plannedEndDate: { from: first.plannedEndDate, to: last ? toLocal(last, b.timeZone).date : null },
      sessions: mine.map((m) => {
        const p = byId.get(m.id)!;
        return {
          id: m.id,
          sequenceNo: m.sequenceNo,
          startsAt: iso(m.startsAt),
          endsAt: iso(m.endsAt),
          status: m.status as "scheduled" | "moved",
          inPast: m.startsAt.getTime() <= now.getTime(),
          replacement: p.slot ? { startsAt: iso(p.slot.startsAt), endsAt: iso(p.slot.endsAt), problems: p.problems } : null,
        };
      }),
      kept: keptRows
        .filter((k) => k.classId === classId)
        .map((k) => ({ id: k.id, startsAt: iso(k.startsAt), reason: k.status === "taught" ? ("taught" as const) : ("has_attendance" as const) })),
    });
  });
  return ok({ ...base, classes });
}

// -------------------------------------------------------------------------------------------
// Writes shared by replan and restore

type Values = { roomId: string | null; teacherId: string | null };

/**
 * Runs one write in its own savepoint. A concurrent writer took the room (23P01), the room is
 * inactive, or the teacher is not at the branch or inactive (23514): retry once without that room or
 * teacher and report `no_room` / `no_teacher` (the session is flagged). Anything else rethrows.
 */
async function withFallback<T>(sp: Tx, v: Values, run: (s: Tx, v: Values, extra: SessionFlagProblem[]) => Promise<T>): Promise<{ value: T; extra: SessionFlagProblem[] }> {
  try {
    return { value: await sp.transaction((s) => run(s, v, [])), extra: [] };
  } catch (e) {
    const f = guardFailure(e);
    if (!f || f.ok) throw e;
    const code = f.error.code;
    let next: Values;
    let extra: SessionFlagProblem[];
    if (code === "classes.room_double_booked" || code === "classes.room_inactive") {
      next = { ...v, roomId: null };
      extra = ["no_room"];
    } else if (code === "classes.teacher_not_at_branch" || code === "classes.teacher_inactive") {
      next = { ...v, teacherId: null };
      extra = ["no_teacher"];
    } else throw e;
    return { value: await sp.transaction((s) => run(s, next, extra)), extra };
  }
}

const merge = (a: SessionFlagProblem[], b: SessionFlagProblem[]): SessionFlagProblem[] => [...new Set([...a, ...b])].sort() as SessionFlagProblem[];

/** Classes locked FOR UPDATE in one statement, by id (one global order: two batches cannot deadlock). */
async function lockClasses(tx: Tx, ctx: PermissionContext, classIds: readonly string[]): Promise<Map<string, ClassRow & { code: string; name: string; plannedEndDate: string | null }>> {
  if (classIds.length === 0) return new Map();
  const rows = await tx
    .select({
      id: schoolClass.id,
      branchId: schoolClass.branchId,
      status: schoolClass.status,
      teacherId: schoolClass.teacherId,
      roomId: schoolClass.roomId,
      maxStudents: schoolClass.maxStudents,
      code: schoolClass.code,
      name: schoolClass.name,
      plannedEndDate: schoolClass.plannedEndDate,
    })
    .from(schoolClass)
    .where(and(eq(schoolClass.tenantId, ctx.tenantId), inArray(schoolClass.id, [...classIds])))
    .orderBy(asc(schoolClass.id))
    .for("update");
  return new Map(rows.map((r) => [r.id, r]));
}

async function lockSessions(tx: Tx, ctx: PermissionContext, sessionIds: readonly string[]) {
  if (sessionIds.length === 0) return [];
  return tx
    .select({
      id: classSession.id,
      classId: classSession.classId,
      branchId: classSession.branchId,
      sequenceNo: classSession.sequenceNo,
      startsAt: classSession.startsAt,
      endsAt: classSession.endsAt,
      roomId: classSession.roomId,
      teacherId: classSession.teacherId,
      substituteTeacherId: classSession.substituteTeacherId,
      status: classSession.status,
      attended: hasAttendance,
    })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), inArray(classSession.id, [...sessionIds])))
    .orderBy(asc(classSession.id))
    .for("update");
}

// -------------------------------------------------------------------------------------------
// Replan: confirm

type LockedClass = ClassRow & { code: string; name: string; plannedEndDate: string | null };
type LockedSession = Awaited<ReturnType<typeof lockSessions>>[number];
type Run = {
  tx: Tx;
  ctx: PermissionContext;
  w: { ctx: PermissionContext; request?: AuditRequest };
  h: typeof holiday.$inferSelect;
  data: PlanData;
  now: Date;
  planned: (Planned & { cls: LockedClass; mine: LockedSession[] })[];
  result: ClosureReplanResult;
};
type Written = Pick<ClosureReplanResult, "cancelled" | "replaced" | "flagged" | "noSlot" | "classes">;

const FALLBACK_CODES = ["classes.room_double_booked", "classes.room_inactive", "classes.teacher_not_at_branch", "classes.teacher_inactive"];
/** A database refusal that `withFallback` answers by retrying the session without its room or teacher. */
function isFallbackFailure(e: unknown): boolean {
  const f = guardFailure(e);
  return Boolean(f && !f.ok && FALLBACK_CODES.includes(f.error.code));
}

/**
 * The whole batch in a fixed number of statements: cancel the sessions (one update), their log rows,
 * the replacements and their log rows (multi-row inserts), one clash check for every class (after
 * the replacements are in, each class seeing only those of the classes before it, as one-by-one
 * would), the flags, the audit entries (one insert, in the order one-by-one writes them), the lesson
 * links and the planned ends. Rows, entries and results are those of `writeReplanOneByOne`.
 */
async function writeReplanSet(run: Run): Promise<Written> {
  const { tx, ctx, w, h, data, now, planned } = run;
  type Item = { cls: LockedClass; s: LockedSession; slot: { startsAt: Date; endsAt: Date } | null; replacementId: string | null; sequenceNo: number; plannedIndex: number };
  const items: Item[] = [];
  planned.forEach((p, plannedIndex) => {
    const byId = new Map(p.plan.map((q) => [q.id, q]));
    let seq = (data.sessions.get(p.cls.id) ?? []).reduce((m, x) => Math.max(m, x.sequenceNo), 0);
    for (const s of p.mine) {
      const slot = byId.get(s.id)!.slot;
      items.push({ cls: p.cls, s, slot, replacementId: slot ? randomUUID() : null, sequenceNo: slot ? ++seq : 0, plannedIndex });
    }
  });
  const valuesOf = (it: Item) => ({ startsAt: it.slot!.startsAt, endsAt: it.slot!.endsAt, roomId: it.cls.roomId, teacherId: it.cls.teacherId });
  const cancelOpts = (it: Item) => ({ reasonCode: "center_closed" as const, holidayId: h.id, replacementId: it.replacementId });

  await tx
    .update(classSession)
    .set({ status: "cancelled", clashFlaggedAt: null, version: sql`${classSession.version} + 1` })
    .where(
      and(
        eq(classSession.tenantId, ctx.tenantId),
        inArray(
          classSession.id,
          items.map((it) => it.s.id),
        ),
      ),
    );
  const cancelRows = await tx
    .insert(scheduleChange)
    .values(items.map((it) => ({ ...cancelChangeRow(it.cls, it.s, cancelOpts(it)), tenantId: ctx.tenantId })))
    .returning({ id: scheduleChange.id, classSessionId: scheduleChange.classSessionId });
  const cancelChange = new Map(cancelRows.map((r) => [r.classSessionId, r.id]));

  const slotted = items.filter((it) => it.slot);
  const replacementChange = new Map<string, string>();
  if (slotted.length > 0) {
    await tx
      .insert(classSession)
      .values(
        slotted.map((it) => ({
          id: it.replacementId!,
          tenantId: ctx.tenantId,
          branchId: it.cls.branchId,
          classId: it.cls.id,
          sequenceNo: it.sequenceNo,
          startsAt: it.slot!.startsAt,
          endsAt: it.slot!.endsAt,
          roomId: it.cls.roomId,
          teacherId: it.cls.teacherId,
        })),
      );
    const rows = await tx
      .insert(scheduleChange)
      .values(
        slotted.map((it) => ({
          ...addedChangeRow(it.cls, { id: it.replacementId!, sequenceNo: it.sequenceNo, ...it.slot! }, valuesOf(it), { kind: "replacement", replacesChangeId: cancelChange.get(it.s.id) }),
          tenantId: ctx.tenantId,
        })),
      )
      .returning({ id: scheduleChange.id, classSessionId: scheduleChange.classSessionId });
    for (const r of rows) replacementChange.set(r.classSessionId!, r.id);
  }

  // The check, with the replacements in: a class sees those of the classes before it only.
  const proposed = await proposeMany(tx, ctx, planned, new Map(slotted.map((it) => [it.replacementId!, it.plannedIndex])));
  const problemsOfSession = new Map(proposed.flatMap((list) => list.map((q) => [q.id, merge(q.problems, [])] as const)));
  const flaggedItems = slotted.filter((it) => needsFlag(problemsOfSession.get(it.s.id)!));
  if (flaggedItems.length > 0) {
    await tx
      .update(classSession)
      .set({ clashFlaggedAt: now })
      .where(
        and(
          eq(classSession.tenantId, ctx.tenantId),
          inArray(
            classSession.id,
            flaggedItems.map((it) => it.replacementId!),
          ),
        ),
      );
  }

  const entries: AuditEntry[] = [];
  for (const it of items) {
    entries.push(cancelAuditEntry(w, it.cls, it.s, cancelChange.get(it.s.id)!, cancelOpts(it)));
    if (!it.slot) continue;
    const problems = problemsOfSession.get(it.s.id)!;
    entries.push(
      addedAuditEntry(w, it.cls, { id: it.replacementId!, sequenceNo: it.sequenceNo, ...it.slot }, replacementChange.get(it.replacementId!)!, valuesOf(it), {
        kind: "replacement",
        replacesChangeId: cancelChange.get(it.s.id),
        replacesSessionId: it.s.id,
        holidayId: h.id,
        flaggedAt: needsFlag(problems) ? now : null,
        problems,
      }),
    );
  }
  await writeAuditMany(tx, entries);

  const classIds = planned.map((p) => p.cls.id);
  await relinkClassesLessons(tx, classIds);
  const plannedEnds = await updatePlannedEnds(tx, ctx, classIds);
  return {
    cancelled: items.length,
    replaced: slotted.length,
    flagged: flaggedItems.length,
    noSlot: items.length - slotted.length,
    classes: planned.map((p) => ({
      classId: p.cls.id,
      plannedEndDate: plannedEnds.get(p.cls.id) ?? null,
      flaggedSessionIds: flaggedItems.filter((it) => it.cls.id === p.cls.id).map((it) => it.replacementId!),
    })),
  };
}

/** `relinkClassLessons` for several classes in one statement, in the order given. */
async function relinkClassesLessons(tx: Tx, classIds: readonly string[]): Promise<void> {
  if (classIds.length === 0) return;
  await tx.execute(
    sql`select app_relink_class_lessons(c.id) from unnest(array[${sql.join(
      classIds.map((id) => sql`${id}`),
      sql`, `,
    )}]::uuid[]) with ordinality as c(id, n) order by c.n`,
  );
}

/** `updatePlannedEnd` for several classes in one statement: the local date of each class's last session that is not cancelled. */
async function updatePlannedEnds(tx: Tx, ctx: PermissionContext, classIds: readonly string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (classIds.length === 0) return out;
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const rows = (await tx.execute(sql`
    update class c
       set planned_end_date = (
         select (max(s.starts_at) at time zone ${timeZone})::date
           from class_session s
          where s.tenant_id = c.tenant_id and s.class_id = c.id and s.status <> 'cancelled')
     where c.tenant_id = ${ctx.tenantId} and c.id in (${sql.join(
       classIds.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
    returning c.id::text as id, c.planned_end_date::text as planned_end_date`)) as unknown as { id: string; planned_end_date: string | null }[];
  for (const r of rows) out.set(r.id, r.planned_end_date);
  return out;
}

/** The one-by-one write: per class, in a savepoint, each session cancelled and replaced in its own savepoint with the room/teacher fallback. */
async function writeReplanOneByOne(run: Run): Promise<void> {
  const { tx, ctx, w, h, now, planned, result } = run;
  for (let i = 0; i < planned.length; i++) {
    const { cls, mine } = planned[i];
    const classId = cls.id;
    // After the classes before it were written: the check sees their replacements.
    const proposals = (await proposeMany(tx, ctx, [planned[i]]))[0];
    const byId = new Map(proposals.map((p) => [p.id, p]));
    const flaggedIds: string[] = [];
    const plannedEndDate = await tx.transaction(async (sp) => {
      for (const s of mine) {
        const p = byId.get(s.id)!;
        const replacementId = p.slot ? randomUUID() : null;
        const { changeId } = await writeCancel(sp, w, cls, s, { reasonCode: "center_closed", holidayId: h.id, replacementId });
        result.cancelled++;
        if (!p.slot || !replacementId) {
          result.noSlot++;
          continue;
        }
        const slot = p.slot;
        const { value: added, extra } = await withFallback(sp, { roomId: cls.roomId, teacherId: cls.teacherId }, (s2, v, more) => {
          const problems = merge(p.problems, more);
          return writeAddedSession(
            s2,
            w,
            cls,
            { startsAt: slot.startsAt, endsAt: slot.endsAt, roomId: v.roomId, teacherId: v.teacherId },
            { kind: "replacement", replacesChangeId: changeId, replacesSessionId: s.id, holidayId: h.id, id: replacementId, flaggedAt: needsFlag(problems) ? now : null, problems },
          );
        });
        result.replaced++;
        if (needsFlag(merge(p.problems, extra))) {
          result.flagged++;
          flaggedIds.push(added.id);
        }
      }
      await relinkClassLessons(sp, classId);
      return updatePlannedEnd(sp, ctx, classId);
    });
    result.classes.push({ classId, plannedEndDate, flaggedSessionIds: flaggedIds });
  }
}

/**
 * Cancels the given affected sessions (reason `center_closed`) and adds their replacements (AC2,
 * AC3, AC5) in one transaction. Sessions that are no longer affected are reported in `skipped`; a
 * double confirm writes nothing. The client repeats with the next preview while `remaining` > 0.
 */
export async function confirmClosureReplan(deps: ClassDeps, ctx: PermissionContext, raw: unknown): Promise<Result<ClosureReplanResult>> {
  const parsed = confirmSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const input = parsed.data;
  const { tx } = deps;
  const holidayId = input.holidayId.toLowerCase();
  const [h] = await tx
    .select()
    .from(holiday)
    .where(and(eq(holiday.tenantId, ctx.tenantId), eq(holiday.id, holidayId)))
    .for("update");
  if (!h) return fail("not_found");
  authorizeScope(ctx, h.branchId, h.id);
  if (h.version !== input.version) return fail("conflict.stale");
  const scope: Scope = { branchId: h.branchId, startDate: h.startDate, endDate: h.endDate };
  const b = await boundsOf(tx, ctx, scope);
  const sessionIds = input.sessionIds.map((x) => x.toLowerCase());

  // Lock order: holiday, classes by id, sessions by id.
  const heads = await tx
    .select({ classId: classSession.classId })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), inArray(classSession.id, sessionIds)));
  const classes = await lockClasses(tx, ctx, [...new Set(heads.map((x) => x.classId))]);
  const locked = await lockSessions(tx, ctx, sessionIds);

  const skipped: { id: string; reason: SkipReason }[] = [];
  const todo: (typeof locked)[number][] = [];
  const found = new Set(locked.map((s) => s.id));
  for (const id of sessionIds) if (!found.has(id)) skipped.push({ id, reason: "not_affected" });
  for (const s of locked) {
    const cls = classes.get(s.classId);
    const reason: SkipReason | null = !cls
      ? "not_affected"
      : s.status === "cancelled"
        ? "cancelled"
        : s.status === "taught"
          ? "taught"
          : s.attended
            ? "has_attendance"
            : cls.status !== "planned" && cls.status !== "open"
              ? "class_closed"
              : s.startsAt < b.from || s.startsAt >= b.to || (scope.branchId !== null && s.branchId !== scope.branchId)
                ? "not_affected"
                : null;
    if (reason) skipped.push({ id: s.id, reason });
    else todo.push(s);
  }
  const todoClassIds = [...new Set(todo.map((s) => s.classId))].sort();
  // Every class the batch changes must be one the user plans (403, audited).
  for (const classId of todoClassIds) authorize(ctx, "write", "classes", classes.get(classId)!.branchId, classEntity(classId));

  const data = await planData(tx, ctx, todoClassIds);
  const result: ClosureReplanResult = { cancelled: 0, replaced: 0, flagged: 0, noSlot: 0, skipped, classes: [], remaining: 0, guests: [] };
  const now = deps.now?.() ?? new Date();
  const w = { ctx, request: deps.request };
  const planned = todoClassIds.map((classId) => {
    const cls = classes.get(classId)!;
    const mine = todo.filter((s) => s.classId === classId).sort((a, c) => a.startsAt.getTime() - c.startsAt.getTime() || a.id.localeCompare(c.id));
    return { cls, mine, ...planClass(cls, mine, data) };
  });
  const run = { tx, ctx, w, h, data, now, planned, result };
  // #399: the cancels undo the sessions' booked make-ups and trials; the classes are locked, so the list holds.
  const guestsBefore = await listSessionGuests(tx, ctx, { sessionIds: todo.map((s) => s.id) });
  // Set-based first (#454): the same statements for 3 and 30 classes. A write the database refuses
  // for one session (a room taken meanwhile, a room or teacher that cannot be used) cannot be
  // retried for that session alone inside one multi-row statement: the savepoint rolls back and the
  // classes are written one by one, session by session, with the fallback of each (`withFallback`).
  const fast =
    planned.length === 0
      ? { cancelled: 0, replaced: 0, flagged: 0, noSlot: 0, classes: [] }
      : await tx
          .transaction((sp) => writeReplanSet({ ...run, tx: sp }))
          .then(
            (done) => done,
            (e: unknown) => {
              if (!isFallbackFailure(e)) throw e;
              return null;
            },
          );
  if (fast) {
    result.cancelled = fast.cancelled;
    result.replaced = fast.replaced;
    result.flagged = fast.flagged;
    result.noSlot = fast.noSlot;
    result.classes = fast.classes;
  } else await writeReplanOneByOne(run);
  result.guests = await settleSessionGuests(tx, w, guestsBefore, (g) => classes.get(g.classId)!.branchId, "session_cancelled");
  if (result.cancelled > 0) {
    await writeAudit(tx, {
      action: "holiday.sessions_replanned",
      entityType: "holiday",
      entityId: h.id,
      branchId: h.branchId,
      metadata: {
        startDate: h.startDate,
        endDate: h.endDate,
        scope: scopeOf(h.branchId),
        classCount: todoClassIds.length,
        cancelledCount: result.cancelled,
        replacementCount: result.replaced,
        flaggedCount: result.flagged,
        noSlotCount: result.noSlot,
        skippedCount: skipped.length,
      },
      request: deps.request,
    });
  }
  result.remaining = await countAffected(tx, ctx, scope, b);
  return ok(result);
}

// -------------------------------------------------------------------------------------------
// Restore (AC4)

type Candidate = {
  cancelledId: string;
  classId: string;
  branchId: string;
  sequenceNo: number;
  startsAt: Date;
  endsAt: Date;
  roomId: string | null;
  teacherId: string | null;
  classCode: string;
  className: string;
  classStatus: string;
  cancelChangeId: string;
  how: "move_back" | "add";
  replacement: { id: string; substituteTeacherId: string | null } | null;
};

/**
 * What a restore could put back. Candidates: sessions cancelled for a closure on the calendar
 * (`center_closed` with a `holiday_id`: by the re-plan, or by hand on a closed day; #369) at a branch
 * in the scope with the original date in the range. Of those: not closed now (the closure before the
 * change is treated as gone when `ignoreHolidayId`), in the future, of a planned or open class, with
 * no live session of the class at that start. The link is not compared with the closure being removed:
 * a session under two overlapping closures is linked to one and comes back with the last of them.
 * `only`: classify exactly these ids.
 * Last departure (#563): a class + start is offered only when the last time a session of the class left
 * that start (a `cancelled` or `moved` change with that `previous_starts_at`, highest `seq`, any reason)
 * was the closure cancel itself. A session restored and then cancelled or moved by hand is not put
 * back by a later closure removal: nothing is offered and ids sent for it are skipped `not_affected`.
 * The confirm gets the same answer under its locks, because it calls this again after them.
 */
async function loadRestore(
  tx: Tx,
  ctx: PermissionContext,
  scope: Scope,
  opts: { now: Date; ignoreHolidayId?: string; only?: readonly string[] },
): Promise<{ timeZone: string; eligible: Candidate[]; skipped: { id: string; reason: SkipReason }[] }> {
  const b = await boundsOf(tx, ctx, scope);
  const all = await tx
    .select({
      cancelledId: classSession.id,
      classId: classSession.classId,
      branchId: classSession.branchId,
      sequenceNo: classSession.sequenceNo,
      startsAt: classSession.startsAt,
      endsAt: classSession.endsAt,
      roomId: classSession.roomId,
      teacherId: classSession.teacherId,
      classCode: schoolClass.code,
      className: schoolClass.name,
      classStatus: schoolClass.status,
      cancelChangeId: scheduleChange.id,
      cancelSeq: scheduleChange.seq,
    })
    .from(classSession)
    .innerJoin(schoolClass, and(eq(schoolClass.tenantId, classSession.tenantId), eq(schoolClass.id, classSession.classId)))
    .innerJoin(
      scheduleChange,
      and(
        eq(scheduleChange.tenantId, classSession.tenantId),
        eq(scheduleChange.classSessionId, classSession.id),
        eq(scheduleChange.kind, "cancelled"),
        eq(scheduleChange.reasonCode, "center_closed"),
        isNotNull(scheduleChange.holidayId),
      ),
    )
    .where(
      and(
        eq(classSession.tenantId, ctx.tenantId),
        eq(classSession.status, "cancelled"),
        gte(classSession.startsAt, b.from),
        lt(classSession.startsAt, b.to),
        scope.branchId ? eq(classSession.branchId, scope.branchId) : undefined,
        // Every closure cancel at the class and start of an id sent, not only the ids sent.
        opts.only
          ? sql`(${classSession.classId}, ${classSession.startsAt}) in (select o.class_id, o.starts_at from class_session o where o.tenant_id = ${ctx.tenantId} and ${inArray(sql`o.id`, [...opts.only])})`
          : undefined,
      ),
    )
    .orderBy(asc(schoolClass.code), asc(schoolClass.id), asc(classSession.startsAt));
  // One offer per class and start time: closing, re-planning, removing and restoring the same day
  // twice leaves several cancelled sessions at one start, and only one can come back (unique
  // class + start). Only the latest cancel (by its change order) can: an older id is always skipped,
  // for the reason of the latest one, "already_back" when that one comes back in this call, or
  // "not_affected" when it could but was not sent.
  const slotOf = (r: { classId: string; startsAt: Date }) => `${r.classId}|${r.startsAt.getTime()}`;
  const newest = new Map<string, (typeof all)[number]>();
  for (const r of all) {
    const k = slotOf(r);
    const m = newest.get(k);
    if (!m || r.cancelSeq > m.cancelSeq) newest.set(k, r);
  }
  const rows = all.filter((r) => newest.get(slotOf(r)) === r);
  const skipped: { id: string; reason: SkipReason }[] = [];
  const asked = opts.only && new Set(opts.only);
  if (opts.only) {
    const seen = new Set(all.map((r) => r.cancelledId));
    for (const id of opts.only) if (!seen.has(id)) skipped.push({ id, reason: "not_affected" });
  }
  if (rows.length === 0) return { timeZone: b.timeZone, eligible: [], skipped };
  const classIds = [...new Set(rows.map((r) => r.classId))];
  const first = rows.reduce((m, r) => (r.startsAt < m ? r.startsAt : m), rows[0].startsAt);
  const last = rows.reduce((m, r) => (r.startsAt > m ? r.startsAt : m), rows[0].startsAt);
  const [closures, live, replacements, departures] = await Promise.all([
    tx.select({ id: holiday.id, branchId: holiday.branchId, startDate: holiday.startDate, endDate: holiday.endDate }).from(holiday).where(eq(holiday.tenantId, ctx.tenantId)),
    tx
      .select({ classId: classSession.classId, startsAt: classSession.startsAt })
      .from(classSession)
      .where(
        and(
          eq(classSession.tenantId, ctx.tenantId),
          inArray(classSession.classId, classIds),
          sql`${classSession.status} <> 'cancelled'`,
          gte(classSession.startsAt, first),
          lte(classSession.startsAt, last),
        ),
      ),
    tx
      .select({
        replacesChangeId: scheduleChange.replacesChangeId,
        id: classSession.id,
        status: classSession.status,
        substituteTeacherId: classSession.substituteTeacherId,
        attended: hasAttendance,
      })
      .from(scheduleChange)
      .innerJoin(classSession, and(eq(classSession.tenantId, scheduleChange.tenantId), eq(classSession.id, scheduleChange.classSessionId)))
      .where(
        and(
          eq(scheduleChange.tenantId, ctx.tenantId),
          eq(scheduleChange.kind, "replacement"),
          inArray(
            scheduleChange.replacesChangeId,
            rows.map((r) => r.cancelChangeId),
          ),
        ),
      ),
    // The latest departure from each class + start, whatever its reason. A move that only changes room,
    // teacher or end time also counts, but it leaves the session standing, so `already_back` answers first.
    tx
      .selectDistinctOn([scheduleChange.classId, scheduleChange.previousStartsAt], {
        id: scheduleChange.id,
        classId: scheduleChange.classId,
        startsAt: scheduleChange.previousStartsAt,
      })
      .from(scheduleChange)
      .where(
        and(
          eq(scheduleChange.tenantId, ctx.tenantId),
          inArray(scheduleChange.classId, classIds),
          inArray(scheduleChange.kind, ["cancelled", "moved"]),
          gte(scheduleChange.previousStartsAt, first),
          lte(scheduleChange.previousStartsAt, last),
        ),
      )
      .orderBy(asc(scheduleChange.classId), asc(scheduleChange.previousStartsAt), desc(scheduleChange.seq)),
  ]);
  const lastDeparture = new Map(departures.map((d) => [`${d.classId}|${d.startsAt!.getTime()}`, d.id]));
  const standing = closures.filter((c) => c.id !== opts.ignoreHolidayId);
  const liveAt = new Set(live.map((l) => `${l.classId}|${l.startsAt.getTime()}`));
  const replacementOf = new Map(replacements.map((r) => [r.replacesChangeId, r]));
  const eligible: Candidate[] = [];
  const reasons = new Map<string, SkipReason>(); // class + start -> why its older cancels are skipped
  for (const r of rows) {
    const reason: SkipReason | null =
      r.classStatus !== "planned" && r.classStatus !== "open"
        ? "class_closed"
        : closedOn(toLocal(r.startsAt, b.timeZone).date, r.branchId, standing)
          ? "still_closed"
          : r.startsAt.getTime() <= opts.now.getTime()
            ? "in_past"
            : liveAt.has(slotOf(r))
              ? "already_back"
              : lastDeparture.get(slotOf(r)) !== r.cancelChangeId
                ? "not_affected"
                : null;
    const sent = !asked || asked.has(r.cancelledId);
    reasons.set(slotOf(r), reason ?? (sent ? "already_back" : "not_affected"));
    if (reason && asked && sent) skipped.push({ id: r.cancelledId, reason });
    if (reason || !sent) continue;
    const rep = replacementOf.get(r.cancelChangeId);
    const movable = rep && (rep.status === "scheduled" || rep.status === "moved") && !rep.attended;
    eligible.push({ ...r, how: movable ? "move_back" : "add", replacement: movable ? { id: rep.id, substituteTeacherId: rep.substituteTeacherId } : null });
  }
  if (asked) for (const r of all) if (newest.get(slotOf(r)) !== r && asked.has(r.cancelledId)) skipped.push({ id: r.cancelledId, reason: reasons.get(slotOf(r))! });
  return { timeZone: b.timeZone, eligible, skipped };
}

/** What a restore would put back (read only), for the closure before it was removed or shortened. */
export async function previewClosureRestore(tx: Tx, ctx: PermissionContext, raw: unknown, now: Date = new Date()): Promise<Result<ClosureRestorePreview>> {
  const parsed = restorePreviewSchema.safeParse(raw);
  if (!parsed.success || parsed.data.endDate < parsed.data.startDate) return invalid();
  const input = parsed.data;
  authorizeScope(ctx, input.branchId);
  const loaded = await loadRestore(tx, ctx, input, { now, ignoreHolidayId: input.ignoreHolidayId });
  const listed = loaded.eligible.slice(0, MAX_REPLAN_BATCH);
  const classes: ClosureRestorePreview["classes"] = [];
  // One set of statements for every class (#454, #462): the preview writes nothing, so no draft depends on another.
  const groups = [...new Set(listed.map((c) => c.classId))].map((classId) => ({ classId, mine: listed.filter((c) => c.classId === classId) }));
  const reports = await checkClashesMany(
    tx,
    ctx,
    groups.map(({ classId, mine }) => ({
      branchId: mine[0].branchId,
      classId,
      sessions: mine.map((c) => ({ key: c.cancelledId, startsAt: c.startsAt, endsAt: c.endsAt, teacherId: c.teacherId, roomId: c.roomId })),
      excludeSessionIds: mine.flatMap((c) => (c.replacement ? [c.replacement.id] : [])),
    })),
  );
  for (const [i, { classId, mine }] of groups.entries()) {
    const by = clashesByKey(reports[i].clashes);
    classes.push({
      classId,
      classCode: mine[0].classCode,
      className: mine[0].className,
      branchId: mine[0].branchId,
      sessions: mine.map((c) => ({
        cancelledId: c.cancelledId,
        sequenceNo: c.sequenceNo,
        startsAt: iso(c.startsAt),
        endsAt: iso(c.endsAt),
        how: c.how,
        replacementId: c.replacement?.id ?? null,
        problems: problemsOf(by.get(c.cancelledId) ?? [], { hasRoom: c.roomId !== null, hasTeacher: c.teacherId !== null }),
      })),
    });
  }
  return ok({ timeZone: loaded.timeZone, total: loaded.eligible.length, classes });
}

/**
 * #369 item 4: the closure id comes from the browser and is audited, so accept it only when the
 * closure still exists for the same branch scope (shortened or edited) or was deleted in this tenant for the same branch
 * scope with a range that covers the restored days (`holiday.deleted` entry).
 */
async function closureIdKnown(tx: Tx, ctx: PermissionContext, input: { holidayId: string; branchId: string | null; startDate: string; endDate: string }): Promise<boolean> {
  const id = input.holidayId.toLowerCase();
  const [row] = await tx
    .select({ branchId: holiday.branchId })
    .from(holiday)
    .where(and(eq(holiday.tenantId, ctx.tenantId), eq(holiday.id, id)))
    .limit(1);
  // Holidays are readable by every role of the tenant (only writes are limited by branch), so the
  // branch of the row must also be the branch being restored.
  if (row) return (row.branchId ?? null) === input.branchId;
  const entries = await findAuditEntries(tx, ctx, { action: "holiday.deleted", entityType: "holiday", entityId: id });
  return entries.some((e) => {
    const start = e.data?.startDate;
    const end = e.data?.endDate;
    return (e.branchId ?? null) === input.branchId && typeof start === "string" && typeof end === "string" && start <= input.startDate && end >= input.endDate;
  });
}

/**
 * Puts the chosen sessions back on their original day (AC4): the replacement moves back (`moved`,
 * reason `closure_removed`) or, when it was taught or gone, a one-off session is added there.
 * Clashing ones are put back and flagged. The cancelled session and its history stay.
 */
export async function confirmClosureRestore(deps: ClassDeps, ctx: PermissionContext, raw: unknown): Promise<Result<ClosureRestoreResult>> {
  const parsed = restoreConfirmSchema.safeParse(raw);
  if (!parsed.success || parsed.data.endDate < parsed.data.startDate) return invalid();
  const input = parsed.data;
  authorizeScope(ctx, input.branchId);
  const { tx } = deps;
  if (!(await closureIdKnown(tx, ctx, input))) return invalid();
  const now = deps.now?.() ?? new Date();
  const scope: Scope = { branchId: input.branchId, startDate: input.startDate, endDate: input.endDate };
  const only = input.cancelledSessionIds.map((x) => x.toLowerCase());
  // Lock order: classes by id, then sessions by id (the cancelled ones and their replacements).
  const first = await loadRestore(tx, ctx, scope, { now, only });
  const heads = await tx
    .select({ classId: classSession.classId })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), inArray(classSession.id, only)));
  const classes = await lockClasses(tx, ctx, [...new Set(heads.map((x) => x.classId))]);
  await lockSessions(tx, ctx, [...only, ...first.eligible.flatMap((c) => (c.replacement ? [c.replacement.id] : []))]);
  // Re-read under the locks: a double confirm finds the sessions back already.
  const { eligible, skipped } = await loadRestore(tx, ctx, scope, { now, only });
  const classIds = [...new Set(eligible.map((c) => c.classId))].sort();
  for (const classId of classIds) authorize(ctx, "write", "classes", classes.get(classId)!.branchId, classEntity(classId));

  const result: ClosureRestoreResult = { movedBack: 0, added: 0, flagged: 0, skipped, classes: [], guests: [] };
  const w = { ctx, request: deps.request };
  // #399: a replacement moved back to another day loses its own booked make-ups and trials.
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const backOn = new Map(eligible.flatMap((c) => (c.how === "move_back" && c.replacement ? [[c.replacement.id, toLocal(c.startsAt, timeZone).date] as const] : [])));
  const guestsBefore = (await listSessionGuests(tx, ctx, { sessionIds: [...backOn.keys()] })).filter((g) => backOn.get(g.classSessionId) !== g.day);
  for (const classId of classIds) {
    const cls = classes.get(classId)!;
    const mine = eligible.filter((c) => c.classId === classId).sort((a, c) => a.startsAt.getTime() - c.startsAt.getTime());
    const draft: ClashDraft = {
      branchId: cls.branchId,
      classId,
      sessions: mine.map((c) => ({ key: c.cancelledId, startsAt: c.startsAt, endsAt: c.endsAt, teacherId: c.teacherId, roomId: c.roomId })),
      excludeSessionIds: mine.flatMap((c) => (c.replacement ? [c.replacement.id] : [])),
      maxStudents: cls.maxStudents,
    };
    const by = clashesByKey((await checkClashes(tx, ctx, draft)).clashes);
    const flaggedIds: string[] = [];
    const plannedEndDate = await tx.transaction(async (sp) => {
      for (const c of mine) {
        const problems = problemsOf(by.get(c.cancelledId) ?? [], { hasRoom: c.roomId !== null, hasTeacher: c.teacherId !== null });
        const target = { startsAt: c.startsAt, endsAt: c.endsAt };
        let finalProblems = problems;
        let sessionId: string;
        if (c.how === "move_back" && c.replacement) {
          const rep = c.replacement;
          const [current] = await sp
            .select({ id: classSession.id, startsAt: classSession.startsAt, endsAt: classSession.endsAt, roomId: classSession.roomId, teacherId: classSession.teacherId })
            .from(classSession)
            .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, rep.id)));
          const { extra } = await withFallback(sp, { roomId: c.roomId, teacherId: c.teacherId }, (s2, v, more) => {
            const all = merge(problems, more);
            return writeMove(
              s2,
              w,
              cls,
              current,
              { ...target, roomId: v.roomId, teacherId: v.teacherId, clearSubstitute: rep.substituteTeacherId !== null && rep.substituteTeacherId === v.teacherId },
              { reasonCode: "closure_removed", holidayId: input.holidayId, flaggedAt: needsFlag(all) ? now : null, problems: all },
            );
          });
          finalProblems = merge(problems, extra);
          sessionId = rep.id;
          result.movedBack++;
        } else {
          const { value, extra } = await withFallback(sp, { roomId: c.roomId, teacherId: c.teacherId }, (s2, v, more) => {
            const all = merge(problems, more);
            return writeAddedSession(
              s2,
              w,
              cls,
              { ...target, roomId: v.roomId, teacherId: v.teacherId },
              { kind: "added", reasonCode: "closure_removed", holidayId: input.holidayId, flaggedAt: needsFlag(all) ? now : null, problems: all },
            );
          });
          finalProblems = merge(problems, extra);
          sessionId = value.id;
          result.added++;
        }
        if (needsFlag(finalProblems)) {
          result.flagged++;
          flaggedIds.push(sessionId);
        }
      }
      await relinkClassLessons(sp, classId);
      return updatePlannedEnd(sp, ctx, classId);
    });
    result.classes.push({ classId, plannedEndDate, flaggedSessionIds: flaggedIds });
  }
  result.guests = await settleSessionGuests(tx, w, guestsBefore, (g) => classes.get(g.classId)!.branchId, "session_moved");
  if (result.movedBack + result.added > 0) {
    await writeAudit(tx, {
      action: "holiday.sessions_restored",
      entityType: "holiday",
      entityId: input.holidayId,
      branchId: input.branchId,
      metadata: {
        startDate: input.startDate,
        endDate: input.endDate,
        scope: scopeOf(input.branchId),
        classCount: classIds.length,
        movedBackCount: result.movedBack,
        addedCount: result.added,
        flaggedCount: result.flagged,
        skippedCount: skipped.length,
      },
      request: deps.request,
    });
  }
  return ok(result);
}

// -------------------------------------------------------------------------------------------
// Flags

/**
 * "Đã xử lý": the planner has looked at a flagged session. The session is checked again as it is;
 * a room double booking or a room over capacity refuses (`classes.clashes`), a teacher or student
 * clash needs a clash override from an allowed role. Then the flag is cleared and the problems
 * still found are written to the entry. Nothing is written when the session is not flagged.
 */
export async function clearSessionFlag(deps: ClassDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string; version: number }>> {
  authorize(ctx, "write", "classes", null, classEntity());
  const parsed = clearSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const input = parsed.data;
  const { tx } = deps;
  const loaded = await loadClassAndSession(tx, ctx, input.id.toLowerCase(), true);
  if (!loaded.ok) return loaded;
  const { cls, session } = loaded.data;
  const [flag] = await tx
    .select({ flaggedAt: classSession.clashFlaggedAt })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, session.id)));
  if (session.version !== input.version) return fail("conflict.stale");
  if (!flag?.flaggedAt || session.status === "cancelled" || session.status === "taught") return ok({ id: session.id, version: session.version });
  const teacherId = session.substituteTeacherId ?? session.teacherId;
  const draft: ClashDraft = {
    branchId: cls.branchId,
    classId: cls.id,
    sessions: [{ key: session.id, startsAt: session.startsAt, endsAt: session.endsAt, teacherId, roomId: session.roomId }],
    excludeSessionIds: [session.id],
    maxStudents: cls.maxStudents,
  };
  const report = await checkClashes(tx, ctx, draft);
  const gate = await gateClashes(tx, ctx, { draft, plannedEndDate: null }, input.clashOverride);
  if (gate.failure) return gate.failure;
  const problems = problemsOf(report.clashes, { hasRoom: session.roomId !== null, hasTeacher: teacherId !== null });
  return ok(
    await tx.transaction(async (sp) => {
      const [row] = await sp
        .update(classSession)
        .set({ clashFlaggedAt: null, version: sql`${classSession.version} + 1` })
        .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, session.id)))
        .returning({ version: classSession.version });
      await writeAudit(sp, {
        action: "class_session.flag_cleared",
        entityType: "class_session",
        entityId: session.id,
        branchId: cls.branchId,
        metadata: { classId: cls.id, startsAt: iso(session.startsAt), flaggedAt: iso(flag.flaggedAt!), problems },
        request: deps.request,
      });
      await auditClashOverride(sp, gate, cls, "session_flag_cleared", deps.request);
      return { id: session.id, version: row.version };
    }),
  );
}

/** Problems of each flagged session of a class (class detail): one clash check for all of them (at most 400). */
export async function flaggedSessionProblems(tx: Tx, ctx: PermissionContext, classId: string): Promise<Map<string, SessionFlagProblem[]>> {
  authorize(ctx, "read", "classes", null, classEntity(classId));
  const rows = await tx
    .select({
      id: classSession.id,
      branchId: classSession.branchId,
      startsAt: classSession.startsAt,
      endsAt: classSession.endsAt,
      roomId: classSession.roomId,
      teacherId: classSession.teacherId,
      substituteTeacherId: classSession.substituteTeacherId,
    })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.classId, classId), inArray(classSession.status, LIVE), sql`${classSession.clashFlaggedAt} is not null`))
    .orderBy(asc(classSession.startsAt))
    .limit(400);
  const out = new Map<string, SessionFlagProblem[]>();
  if (rows.length === 0) return out;
  const draft: ClashDraft = {
    branchId: rows[0].branchId,
    classId,
    sessions: rows.map((r) => ({ key: r.id, startsAt: r.startsAt, endsAt: r.endsAt, teacherId: r.substituteTeacherId ?? r.teacherId, roomId: r.roomId })),
    excludeSessionIds: rows.map((r) => r.id),
  };
  const by = clashesByKey((await checkClashes(tx, ctx, draft)).clashes);
  for (const r of rows) out.set(r.id, problemsOf(by.get(r.id) ?? [], { hasRoom: r.roomId !== null, hasTeacher: (r.substituteTeacherId ?? r.teacherId) !== null }));
  return out;
}

/** Affected sessions still on each closure (one grouped statement for the whole list). */
export async function pendingCounts(tx: Tx, ctx: PermissionContext, closures: readonly { id: string; endDate: string; startDate: string }[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (closures.length === 0) return out;
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const from = localToUtc(
    closures.reduce((m, c) => (c.startDate < m ? c.startDate : m), closures[0].startDate),
    "00:00",
    timeZone,
  );
  const to = localToUtc(
    addDays(
      closures.reduce((m, c) => (c.endDate > m ? c.endDate : m), closures[0].endDate),
      1,
    ),
    "00:00",
    timeZone,
  );
  const rows = (await tx.execute(sql`
    select h.id::text as id, count(cs.id)::int as n
    from holiday h
    join class c on c.tenant_id = h.tenant_id and c.status in ('planned', 'open') and (h.branch_id is null or c.branch_id = h.branch_id)
    join class_session cs on cs.tenant_id = c.tenant_id and cs.class_id = c.id and cs.status in ('scheduled', 'moved')
      and cs.starts_at >= ${from.toISOString()}::timestamptz and cs.starts_at < ${to.toISOString()}::timestamptz
      and (cs.starts_at at time zone ${timeZone})::date between h.start_date and h.end_date
    where h.tenant_id = ${ctx.tenantId}
      and h.id in (${sql.join(
        closures.map((c) => sql`${c.id}::uuid`),
        sql`, `,
      )})
      and not exists (select 1 from attendance a where a.tenant_id = cs.tenant_id and a.class_session_id = cs.id)
    group by h.id`)) as unknown as { id: string; n: number }[];
  for (const r of rows) out.set(r.id, r.n);
  return out;
}

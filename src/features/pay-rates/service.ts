// Teacher pay rates (issue #141, slice C; architecture.md "Migrated: pay rate pick and audit"; defaults
// rows 13 and 64). Rules:
// - Who (AC4): the owner, accountants and HR of a branch write (permission `teacher_pay`); branch managers
//   read their branches' rates; a teacher reads their own (the profile's linked login decides, never
//   `ownRows`); sales and everyone else get 403 (audited by the entry point) before anything is looked up.
//   The database checks the same again (restricted_pay_* policies).
// - AC1: a rate is one row per branch. "All branches" writes one row per branch in (the caller's write
//   branches) and (the teacher's branches) and (for a course rate, the branches offering the course) in one
//   transaction, with one audit entry per row.
// - AC2 (defaults row 64): the most specific rate wins (course, then level, then general; the latest start
//   day within the scope). previewPayRate runs app_pay_rate_pick, the function the pay build uses; a draft is
//   inserted in a savepoint, picked and rolled back.
// - AC3: there is no end day. A change of pay is a new rate from a later day; a rate may be corrected or
//   deleted only while no approved statement (corrections) or no statement line at all (delete) uses it, so
//   approved statements are never recalculated. A start day in the past is allowed; the screen warns.
// - AC5: pay_rate.created / .changed / .deleted, one entry per row, with the metadata allowlisted in
//   src/lib/audit/metadata.ts.
import { and, asc, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { branch, course, courseBranch, payRate, teacher, teacherBranch, type PayRateUnit, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { allowedBranchIdsFor, can, ForbiddenError, permissionScope, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { authorizePayRates } from "./access";
import { createRatesSchema, deleteRateSchema, listRatesSchema, previewRateSchema, scopeOf, updateRateSchema, type RateScope } from "./form";

export type PayRateDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

/** A refusal that ends the work inside a savepoint (the savepoint rolls back; the answer is returned). */
class Abort extends Error {
  constructor(readonly result: { ok: false; error: { code: ErrorCode; fields?: Record<string, ErrorCode> } }) {
    super("aborted");
  }
}

function invalid(error: { issues: { path: PropertyKey[]; message: string }[] }) {
  const fields: Record<string, ErrorCode> = {};
  for (const i of error.issues) {
    const key = i.path.map(String).join(".");
    if (key && !fields[key] && /^(pay_rate\.[a-z_]+|validation\.[a-z_]+)$/.test(i.message)) fields[key] = i.message as ErrorCode;
  }
  return fail("validation.invalid", { fields });
}

/** The database's refusals of a rate, as answers. A row-security refusal (42501) is a ForbiddenError. */
export function mapPayRateError(err: unknown, refuse: () => ForbiddenError): Result<never> | null {
  const c = pgError(err);
  if (c.code === "23505") return fail("pay_rate.duplicate");
  if (c.code === "23503") return fail(c.constraint_name === "pay_statement_line_pay_rate_fk" ? "pay_rate.in_use" : "not_found");
  if (c.code === "23514") {
    switch (c.constraint_name) {
      case "pay_rate_teacher_branch":
        return fail("pay_rate.teacher_not_at_branch");
      case "pay_rate_locked":
        return fail("pay_rate.locked");
      case "pay_rate_immutable":
        return fail("pay_rate.immutable");
      default:
        return fail("validation.invalid");
    }
  }
  if (c.code === "22023") return fail("validation.invalid");
  if (c.code === "42501") throw refuse();
  return null;
}

const refuser = (ctx: PermissionContext, action: "read" | "write", branchId: string | null) => () =>
  new ForbiddenError({ ctx, action, resource: "teacher_pay", branchId, reason: "role" });

// ---------------------------------------------------------------------------------------------
// Shared lookups
// ---------------------------------------------------------------------------------------------

type TeacherInfo = { id: string; fullName: string; appUserId: string | null; branchIds: string[] };

/** The teacher as the caller's row security shows them, with the branches they teach at; null when not visible. */
async function loadTeacher(tx: Tx, teacherId: string): Promise<TeacherInfo | null> {
  const [t] = await tx
    .select({ id: teacher.id, fullName: teacher.fullName, appUserId: teacher.appUserId, homeBranchId: teacher.homeBranchId })
    .from(teacher)
    .where(eq(teacher.id, teacherId));
  if (!t) return null;
  const rows = await tx.select({ branchId: teacherBranch.branchId }).from(teacherBranch).where(eq(teacherBranch.teacherId, teacherId));
  return { id: t.id, fullName: t.fullName, appUserId: t.appUserId, branchIds: [...new Set(rows.map((r) => r.branchId))] };
}

/** Whether `level` is one of the levels of the course catalogue, exactly as stored (`course.level`). */
async function levelExists(tx: Tx, level: string): Promise<boolean> {
  const [row] = await tx.select({ level: course.level }).from(course).where(eq(course.level, level)).limit(1);
  return Boolean(row);
}

/** The branches among `branchIds` that offer the course. */
async function branchesOffering(tx: Tx, courseId: string, branchIds: string[]): Promise<Set<string>> {
  if (branchIds.length === 0) return new Set();
  const rows = await tx
    .select({ branchId: courseBranch.branchId })
    .from(courseBranch)
    .where(and(eq(courseBranch.courseId, courseId), inArray(courseBranch.branchId, branchIds)));
  return new Set(rows.map((r) => r.branchId));
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

export type RatePhase = "upcoming" | "current" | "superseded";

export type PayRateItem = {
  id: string;
  branchId: string;
  scope: RateScope;
  unit: PayRateUnit;
  amountVnd: number;
  courseId: string | null;
  courseName: string | null;
  level: string | null;
  effectiveFrom: string;
  version: number;
  /** current = the latest started rate of its scope at its branch; superseded = an earlier one; upcoming = not started. */
  phase: RatePhase;
  /** Any statement line (draft or approved) uses it: it cannot be deleted. */
  inUse: boolean;
  /** A line of an approved statement uses it: it cannot be corrected, only replaced by a rate from a later day. */
  locked: boolean;
  canEdit: boolean;
  canDelete: boolean;
};

export type PayRatesScreen = {
  teacher: { id: string; fullName: string };
  /** The branches shown: the caller's readable branches the teacher teaches at (and any with a rate). */
  branches: { id: string; name: string; writable: boolean }[];
  /** Active courses offered at those branches, for the course choice and the preview. */
  courses: { id: string; name: string; level: string | null; branchIds: string[] }[];
  /** The levels of the course catalogue (write roles only). */
  levels: string[];
  /** Last day of the latest approved pay period of the center; null when none (write roles only). */
  lastApprovedPeriodEnd: string | null;
  /** First day shown as today in the center's time zone. */
  today: string;
  timeZone: string;
  canEdit: boolean;
  rates: PayRateItem[];
};

/** The teacher's rates the caller reads (AC4): per branch, newest start first, with phase and usage flags. */
export async function listPayRates(deps: PayRateDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PayRatesScreen>> {
  const { tx } = deps;
  // A refused role never reaches a lookup; a teacher passes here and is decided by whose rates these are.
  authorizePayRates(ctx, "read", null, { subjectUserId: ctx.userId });
  const parsed = listRatesSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const teacherId = parsed.data.teacherId.toLowerCase();
  const t = await loadTeacher(tx, teacherId);
  if (!t) return fail("not_found");
  authorizePayRates(ctx, "read", null, { teacherId, subjectUserId: t.appUserId });
  let readable = allowedBranchIdsFor(ctx, "read", "teacher_pay");
  if (parsed.data.branchId) {
    const b = parsed.data.branchId.toLowerCase();
    authorizePayRates(ctx, "read", b, { teacherId, subjectUserId: t.appUserId });
    readable = [b];
  }
  const writeBranches = new Set(allowedBranchIdsFor(ctx, "write", "teacher_pay"));
  const canEdit = writeBranches.size > 0;
  const { today, timeZone } = await tenantToday(deps, ctx.tenantId);
  const empty: PayRatesScreen = {
    teacher: { id: t.id, fullName: t.fullName },
    branches: [],
    courses: [],
    levels: [],
    lastApprovedPeriodEnd: null,
    today,
    timeZone,
    canEdit,
    rates: [],
  };
  if (readable.length === 0) return ok(empty);

  // One query for the rates, with the usage flags and the course name; no per-row queries.
  const rows = await tx
    .select({
      r: payRate,
      courseName: course.name,
      inUse: sql<boolean>`exists (select 1 from pay_statement_line l where l.tenant_id = ${payRate.tenantId} and l.pay_rate_id = ${payRate.id})`,
      locked: sql<boolean>`exists (select 1 from pay_statement_line l join pay_statement s on s.tenant_id = l.tenant_id and s.id = l.statement_id
                                    where l.tenant_id = ${payRate.tenantId} and l.pay_rate_id = ${payRate.id} and s.status <> 'draft')`,
    })
    .from(payRate)
    .leftJoin(course, and(eq(course.tenantId, payRate.tenantId), eq(course.id, payRate.courseId)))
    .where(and(eq(payRate.teacherId, teacherId), inArray(payRate.branchId, readable)))
    .orderBy(asc(payRate.branchId), desc(payRate.effectiveFrom), asc(payRate.id));

  // current = the latest started rate of each (branch, course, level) group.
  const key = (r: typeof payRate.$inferSelect) => `${r.branchId}|${r.courseId ?? ""}|${r.level ?? ""}`;
  const latestStarted = new Map<string, string>();
  for (const { r } of rows) {
    if (r.effectiveFrom > today) continue;
    const k = key(r);
    const best = latestStarted.get(k);
    if (best === undefined || r.effectiveFrom > best) latestStarted.set(k, r.effectiveFrom);
  }
  const rates: PayRateItem[] = rows.map(({ r, courseName, inUse, locked }) => {
    const phase: RatePhase = r.effectiveFrom > today ? "upcoming" : latestStarted.get(key(r)) === r.effectiveFrom ? "current" : "superseded";
    const writable = writeBranches.has(r.branchId);
    return {
      id: r.id,
      branchId: r.branchId,
      scope: scopeOf(r),
      unit: r.unit,
      amountVnd: r.amountVnd,
      courseId: r.courseId,
      courseName: courseName ?? null,
      level: r.level,
      effectiveFrom: r.effectiveFrom,
      version: r.version,
      phase,
      inUse: inUse === true,
      locked: locked === true,
      canEdit: writable && locked !== true,
      canDelete: writable && inUse !== true,
    };
  });

  // Branches shown: the readable ones the teacher teaches at, and any other readable branch that has a rate.
  const shown = readable.filter((b) => t.branchIds.includes(b) || rates.some((r) => r.branchId === b));
  if (shown.length === 0) return ok({ ...empty, rates });
  const branches = (await tx.select({ id: branch.id, name: branch.name }).from(branch).where(inArray(branch.id, shown)).orderBy(asc(branch.name))).map((b) => ({
    ...b,
    writable: writeBranches.has(b.id) && t.branchIds.includes(b.id),
  }));

  let courses: PayRatesScreen["courses"] = [];
  let levels: string[] = [];
  let lastApprovedPeriodEnd: string | null = null;
  if (canEdit) {
    const offers = await tx
      .select({ id: course.id, name: course.name, level: course.level, branchId: courseBranch.branchId })
      .from(courseBranch)
      .innerJoin(course, and(eq(course.tenantId, courseBranch.tenantId), eq(course.id, courseBranch.courseId)))
      .where(and(inArray(courseBranch.branchId, shown), eq(course.status, "active")))
      .orderBy(asc(course.name));
    const byCourse = new Map<string, PayRatesScreen["courses"][number]>();
    for (const o of offers) {
      const entry = byCourse.get(o.id) ?? { id: o.id, name: o.name, level: o.level, branchIds: [] };
      entry.branchIds.push(o.branchId);
      byCourse.set(o.id, entry);
    }
    courses = [...byCourse.values()];
    levels = (await tx.selectDistinct({ level: course.level }).from(course).where(isNotNull(course.level)).orderBy(asc(course.level))).flatMap((r) => (r.level ? [r.level] : []));
    const [p] = await tx.execute<{ last: string | null }>(sql`select max(ends_on)::text as last from payroll_period where status = 'approved'`);
    lastApprovedPeriodEnd = p?.last ?? null;
  }
  return ok({ ...empty, branches, courses, levels, lastApprovedPeriodEnd, rates });
}

// ---------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------

type RateRow = typeof payRate.$inferSelect;

export type RatesCreated = { createdIds: string[]; branchIds: string[] };

type NewRate = { unit: PayRateUnit; amountVnd: number; effectiveFrom: string; courseId?: string | null; level?: string | null };

/**
 * Validates and inserts a rate at each branch (the caller's transaction or savepoint). Row-by-row work the database
 * decides (duplicate, teacher not at branch) comes back as its own constraint error.
 */
async function insertRates(
  tx: Tx,
  ctx: PermissionContext,
  t: TeacherInfo,
  branchIds: string[] | "all",
  rate: NewRate,
): Promise<Result<{ rows: RateRow[]; allBranches: boolean }>> {
  const courseId = rate.courseId ? rate.courseId.toLowerCase() : null;
  const level = rate.level ?? null;
  if (level !== null && !(await levelExists(tx, level))) return fail("validation.invalid", { fields: { level: "pay_rate.unknown_level" } });

  const writable = allowedBranchIdsFor(ctx, "write", "teacher_pay");
  let targets: string[];
  if (branchIds === "all") {
    targets = writable.filter((b) => t.branchIds.includes(b));
    if (courseId) {
      const offered = await branchesOffering(tx, courseId, targets);
      targets = targets.filter((b) => offered.has(b));
    }
    if (targets.length === 0) return fail("pay_rate.no_branch");
  } else {
    targets = [...new Set(branchIds.map((b) => b.toLowerCase()))];
    // Every chosen branch is the caller's to write (403 otherwise), taught at by the teacher and, for a course, offering it.
    for (const b of targets) authorizePayRates(ctx, "write", b, { teacherId: t.id });
    if (targets.some((b) => !t.branchIds.includes(b))) return fail("pay_rate.teacher_not_at_branch");
    if (courseId) {
      const offered = await branchesOffering(tx, courseId, targets);
      if (targets.some((b) => !offered.has(b))) return fail("pay_rate.course_not_at_branch");
    }
  }
  const rows = await tx
    .insert(payRate)
    .values(
      targets.map((b) => ({
        tenantId: ctx.tenantId,
        branchId: b,
        teacherId: t.id,
        unit: rate.unit,
        amountVnd: rate.amountVnd,
        courseId,
        level,
        effectiveFrom: rate.effectiveFrom,
      })),
    )
    .returning();
  return ok({ rows, allBranches: branchIds === "all" });
}

/** AC1: adds a rate at the chosen branches (or all the caller may write that the teacher teaches at), from a day. */
export async function createPayRates(deps: PayRateDeps, ctx: PermissionContext, raw: unknown): Promise<Result<RatesCreated>> {
  const { tx } = deps;
  authorizePayRates(ctx, "write");
  const parsed = createRatesSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const teacherId = input.teacherId.toLowerCase();
  const t = await loadTeacher(tx, teacherId);
  if (!t) return fail("not_found");
  try {
    return await tx.transaction(async (sp) => {
      const made = await insertRates(sp, ctx, t, input.branchIds, input);
      if (!made.ok) throw new Abort(made);
      const { rows, allBranches } = made.data;
      for (const r of rows) {
        await writeAudit(sp, {
          action: "pay_rate.created",
          entityType: "pay_rate",
          entityId: r.id,
          branchId: r.branchId,
          metadata: {
            teacherId: r.teacherId,
            scope: scopeOf(r),
            courseId: r.courseId,
            unit: r.unit,
            amountVnd: r.amountVnd,
            effectiveFrom: r.effectiveFrom,
            allBranches,
            branchCount: rows.length,
          },
          request: deps.request,
        });
      }
      return ok({ createdIds: rows.map((r) => r.id), branchIds: rows.map((r) => r.branchId) });
    });
  } catch (err) {
    if (err instanceof Abort) return err.result;
    const mapped = mapPayRateError(err, refuser(ctx, "write", null));
    if (mapped) return mapped;
    throw err;
  }
}

async function loadRate(tx: Tx, ctx: PermissionContext, rateId: string, action: "write"): Promise<Result<RateRow>> {
  const [r] = await tx.select().from(payRate).where(eq(payRate.id, rateId));
  if (!r) return fail("not_found");
  authorizePayRates(ctx, action, r.branchId, { teacherId: r.teacherId });
  return ok(r);
}

/** Corrects a rate's unit, amount or start day (version-checked); teacher, branch, course and level never change. */
export async function updatePayRate(deps: PayRateDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ rateId: string; version: number }>> {
  const { tx } = deps;
  authorizePayRates(ctx, "write");
  const parsed = updateRateSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const found = await loadRate(tx, ctx, input.rateId.toLowerCase(), "write");
  if (!found.ok) return found;
  const r = found.data;
  if (r.version !== input.version) return fail("conflict.stale");
  if (r.unit === input.unit && r.amountVnd === input.amountVnd && r.effectiveFrom === input.effectiveFrom) return ok({ rateId: r.id, version: r.version });
  try {
    return await tx.transaction(async (sp) => {
      const [row] = await sp
        .update(payRate)
        .set({ unit: input.unit, amountVnd: input.amountVnd, effectiveFrom: input.effectiveFrom, version: sql`${payRate.version} + 1` })
        .where(and(eq(payRate.id, r.id), eq(payRate.version, r.version)))
        .returning();
      if (!row) return fail("conflict.stale");
      await writeAudit(sp, {
        action: "pay_rate.changed",
        entityType: "pay_rate",
        entityId: r.id,
        branchId: r.branchId,
        metadata: {
          teacherId: r.teacherId,
          scope: scopeOf(r),
          courseId: r.courseId,
          previousUnit: r.unit,
          unit: row.unit,
          previousAmountVnd: r.amountVnd,
          amountVnd: row.amountVnd,
          previousEffectiveFrom: r.effectiveFrom,
          effectiveFrom: row.effectiveFrom,
        },
        request: deps.request,
      });
      return ok({ rateId: r.id, version: row.version });
    });
  } catch (err) {
    const mapped = mapPayRateError(err, refuser(ctx, "write", r.branchId));
    if (mapped) return mapped;
    throw err;
  }
}

/** Deletes a rate no statement line uses (version-checked). */
export async function deletePayRate(deps: PayRateDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ rateId: string }>> {
  const { tx } = deps;
  authorizePayRates(ctx, "write");
  const parsed = deleteRateSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const found = await loadRate(tx, ctx, parsed.data.rateId.toLowerCase(), "write");
  if (!found.ok) return found;
  const r = found.data;
  if (r.version !== parsed.data.version) return fail("conflict.stale");
  try {
    return await tx.transaction(async (sp) => {
      const [row] = await sp
        .delete(payRate)
        .where(and(eq(payRate.id, r.id), eq(payRate.version, r.version)))
        .returning({ id: payRate.id });
      if (!row) return fail("conflict.stale");
      await writeAudit(sp, {
        action: "pay_rate.deleted",
        entityType: "pay_rate",
        entityId: r.id,
        branchId: r.branchId,
        metadata: { teacherId: r.teacherId, scope: scopeOf(r), courseId: r.courseId, unit: r.unit, amountVnd: r.amountVnd, effectiveFrom: r.effectiveFrom },
        request: deps.request,
      });
      return ok({ rateId: r.id });
    });
  } catch (err) {
    const mapped = mapPayRateError(err, refuser(ctx, "write", r.branchId));
    if (mapped) return mapped;
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Preview (AC2)
// ---------------------------------------------------------------------------------------------

export type RatePick = {
  id: string;
  scope: RateScope;
  unit: PayRateUnit;
  amountVnd: number;
  courseId: string | null;
  level: string | null;
  effectiveFrom: string;
};

export type RatePreview = {
  /** The rate that prices a session of that course on that day; null = none (the session would be unpriced). */
  rate: RatePick | null;
  /** The rate is the unsaved draft being previewed. */
  draft: boolean;
};

type PickRow = { id: string | null; unit: PayRateUnit | null; amount_vnd: string | null; course_id: string | null; level: string | null; effective_from: string | null };

async function pick(tx: Tx, teacherId: string, branchId: string, courseId: string | null, dayIso: string): Promise<RatePick | null> {
  const [p] = await tx.execute<PickRow>(sql`
    select p.id, p.unit, p.amount_vnd::text as amount_vnd, p.course_id, p.level, p.effective_from::text as effective_from
    from app_pay_rate_pick(${teacherId}::uuid, ${branchId}::uuid, ${courseId}::uuid, ${dayIso}::date) p`);
  if (!p || p.id === null || p.unit === null || p.amount_vnd === null || p.effective_from === null) return null;
  return { id: p.id, scope: scopeOf({ courseId: p.course_id, level: p.level }), unit: p.unit, amountVnd: Number(p.amount_vnd), courseId: p.course_id, level: p.level, effectiveFrom: p.effective_from };
}

class PreviewDone extends Error {
  constructor(readonly preview: RatePreview) {
    super("preview done");
  }
}

/**
 * AC2: which rate applies to a sample session (teacher, branch, course, day). Readers: everyone who may read the
 * teacher's rates at the branch. A `draft` (write roles only) is inserted in a savepoint, picked with the rates that
 * exist and rolled back: nothing is kept and nothing is audited.
 */
export async function previewPayRate(deps: PayRateDeps, ctx: PermissionContext, raw: unknown): Promise<Result<RatePreview>> {
  const { tx } = deps;
  authorizePayRates(ctx, "read", null, { subjectUserId: ctx.userId });
  const parsed = previewRateSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { draft, ...sample } = parsed.data;
  const teacherId = sample.teacherId.toLowerCase();
  const branchId = sample.branchId.toLowerCase();
  const courseId = sample.courseId ? sample.courseId.toLowerCase() : null;
  const t = await loadTeacher(tx, teacherId);
  if (!t) return fail("not_found");
  authorizePayRates(ctx, "read", branchId, { teacherId, subjectUserId: t.appUserId });
  try {
    if (!draft) return ok({ rate: await pick(tx, teacherId, branchId, courseId, sample.day), draft: false });
    authorizePayRates(ctx, "write", branchId, { teacherId });
    await tx.transaction(async (sp) => {
      const made = await insertRates(sp, ctx, t, [branchId], draft);
      if (!made.ok) throw new Abort(made);
      const draftId = made.data.rows[0].id;
      const picked = await pick(sp, teacherId, branchId, courseId, sample.day);
      throw new PreviewDone({ rate: picked, draft: picked?.id === draftId });
    });
    return fail("internal");
  } catch (err) {
    if (err instanceof PreviewDone) return ok(err.preview);
    if (err instanceof Abort) return err.result;
    const mapped = mapPayRateError(err, refuser(ctx, "read", branchId));
    if (mapped) return mapped;
    throw err;
  }
}

/** The signed-in teacher's own profile id (the active profile linked to the login), or null. */
export async function getOwnTeacherId(tx: Tx, ctx: PermissionContext): Promise<string | null> {
  if (ctx.role !== "teacher") return null;
  const [row] = await tx.select({ id: teacher.id }).from(teacher).where(and(eq(teacher.tenantId, ctx.tenantId), sql`${teacher.id} = app_current_teacher_id()`));
  return row?.id ?? null;
}

// ---------------------------------------------------------------------------------------------
// Pay-focused teacher list (issue #306)
// ---------------------------------------------------------------------------------------------

export type PayTeacherItem = {
  id: string;
  fullName: string;
  /** Names of the branches the caller reads pay at that the teacher teaches at. Others are not named. */
  branchNames: string[];
};

/**
 * The teachers whose pay rates the caller may open, by name: teachers who teach at (or have their home in) one of
 * `branchIds` (the switcher's scope) where the caller reads pay. Only the name and those branches' names are returned;
 * nothing else of the profile (that stays behind the `teachers` permission) and no pay figures. A teacher login
 * (`own` scope) is refused: they open their own rates elsewhere.
 */
export async function listPayTeachers(deps: Pick<PayRateDeps, "tx">, ctx: PermissionContext, branchIds: readonly string[]): Promise<PayTeacherItem[]> {
  const { tx } = deps;
  authorizePayRates(ctx, "read", null);
  if (permissionScope(ctx, "read", "teacher_pay") === "own") throw refuser(ctx, "read", null)();
  const scope = [...new Set(branchIds.filter((b) => can(ctx, "read", "teacher_pay", b)))];
  if (scope.length === 0) return [];
  const links = await tx
    .select({ teacherId: teacherBranch.teacherId, branchId: teacherBranch.branchId })
    .from(teacherBranch)
    .where(and(eq(teacherBranch.tenantId, ctx.tenantId), inArray(teacherBranch.branchId, scope)));
  const rows = await tx
    .select({ id: teacher.id, fullName: teacher.fullName, homeBranchId: teacher.homeBranchId })
    .from(teacher)
    .where(and(eq(teacher.tenantId, ctx.tenantId), or(inArray(teacher.homeBranchId, scope), inArray(teacher.id, [...new Set(links.map((l) => l.teacherId))]))))
    .orderBy(asc(sql`lower(${teacher.fullName})`), asc(teacher.id));
  if (rows.length === 0) return [];
  const branches = await tx.select({ id: branch.id, name: branch.name }).from(branch).where(and(eq(branch.tenantId, ctx.tenantId), inArray(branch.id, scope)));
  const nameOf = new Map(branches.map((b) => [b.id, b.name]));
  return rows.map((r) => {
    const ids = new Set([r.homeBranchId, ...links.filter((l) => l.teacherId === r.id).map((l) => l.branchId)]);
    const names = scope.filter((b) => ids.has(b)).flatMap((b) => (nameOf.has(b) ? [nameOf.get(b)!] : []));
    return { id: r.id, fullName: r.fullName, branchNames: names };
  });
}

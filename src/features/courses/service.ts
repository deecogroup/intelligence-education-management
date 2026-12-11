// Course catalogue (issue #29). Rules (docs/decisions/defaults.md rows 30 and 36):
// - One catalogue per center; each course lists the branches where it is offered.
// - The owner manages every course and sets every fee. A branch manager adds and edits courses
//   offered only at their own branches, and cannot set fees (the database checks both:
//   app_can_manage_course(), course_fee owner-only policies).
// - One fee per course: stored per offered branch (course_fee is branch-scoped), the same
//   amount in each row. Changing it never touches enrolments, which keep their own price.
// - Fees are read like tuition: not by HR or teachers (no fee field at all for them).
// - A course is retired, never deleted, once it has enrolments (the foreign key refuses).
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { BILLING_UNITS, branch, course, courseBranch, courseFee, type Tx } from "@/db";
import type { AuditRequest } from "@/lib/audit";
import { writeAudit } from "@/lib/audit";
import type { CourseAuditField } from "@/lib/audit/actions";
import { fail, ok, type Result } from "@/lib/errors";
import { parseVnd } from "@/lib/format/money";
import { allowedBranchIdsFor, authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";

export type CourseStatus = "active" | "retired";

export type CourseView = {
  id: string;
  name: string;
  level: string | null;
  billingUnit: (typeof BILLING_UNITS)[number];
  /** Sessions or months, by billing unit. */
  length: number;
  sessionMinutes: number;
  status: CourseStatus;
  branchIds: string[];
  version: number;
  /** Whether this user may edit the course (owner, or its branches are all theirs). */
  canEdit: boolean;
  /**
   * Present only for roles that may read list prices, and only for a course offered at one of
   * the branches whose prices they may read (course_fee is branch-scoped); null = no fee yet.
   */
  feeVnd?: number | null;
};

const name = z
  .string()
  .transform((s) => s.normalize("NFC").trim().replace(/\s+/g, " "))
  .pipe(z.string().min(1).max(120));
const optionalText = z
  .string()
  .transform((s) => s.normalize("NFC").trim().replace(/\s+/g, " "))
  .pipe(z.string().max(60))
  .transform((s) => (s === "" ? null : s));
const smallInt = (max: number) => z.coerce.number().int().min(1).max(max);
const fee = z
  .union([z.string(), z.number()])
  .transform((v, c) => {
    if (v === "") return null;
    const n = parseVnd(v);
    if (n === null) c.addIssue({ code: "custom", message: "invalid" });
    return n;
  })
  .nullable();

export const courseInputSchema = z.strictObject({
  name,
  level: optionalText,
  billingUnit: z.enum(BILLING_UNITS),
  length: smallInt(500),
  sessionMinutes: smallInt(600),
  branchIds: z.array(z.uuid()).min(1).max(100),
  /** Owner only; empty = no fee (a branch manager's course waits for the owner's fee). */
  feeVnd: fee.optional(),
});
export type CourseInput = z.input<typeof courseInputSchema>;

export const courseUpdateSchema = courseInputSchema.extend({
  // May be empty when every offer is at a closed branch (those are kept; checked after merging).
  branchIds: z.array(z.uuid()).max(100),
  id: z.uuid(),
  version: z.coerce.number().int().min(1),
  status: z.enum(["active", "retired"]),
});
export type CourseUpdateInput = z.input<typeof courseUpdateSchema>;

const fieldErrors = (error: z.ZodError) =>
  Object.fromEntries(error.issues.map((i) => [String(i.path[0] ?? "form"), "validation.invalid" as const]));

/** The courses of the center, by name; fees only for roles that may read list prices. */
export async function listCourses(tx: Tx, ctx: PermissionContext): Promise<CourseView[]> {
  authorize(ctx, "read", "courses", null, { entity: { type: "course" } });
  const rows = await tx.select().from(course).where(eq(course.tenantId, ctx.tenantId)).orderBy(asc(course.status), asc(course.name));
  if (rows.length === 0) return [];
  const offers = await tx
    .select({ courseId: courseBranch.courseId, branchId: courseBranch.branchId })
    .from(courseBranch)
    .where(eq(courseBranch.tenantId, ctx.tenantId));
  const branchesOf = new Map<string, string[]>();
  for (const o of offers) branchesOf.set(o.courseId, [...(branchesOf.get(o.courseId) ?? []), o.branchId]);
  const outside = await coursesWithClassOutside(tx, ctx, rows.map((r) => r.id));
  const fees = can(ctx, "read", "course_fees") ? await readFees(tx, ctx.tenantId) : null;
  const feeBranches = new Set(allowedBranchIdsFor(ctx, "read", "course_fees"));
  return rows.map((r) => {
    const branchIds = branchesOf.get(r.id) ?? [];
    const view: CourseView = {
      id: r.id,
      name: r.name,
      level: r.level,
      billingUnit: r.billingUnit,
      length: (r.billingUnit === "sessions" ? r.sessionCount : r.monthCount) ?? 0,
      sessionMinutes: r.sessionMinutes,
      status: r.status as CourseStatus,
      branchIds,
      version: r.version,
      canEdit: mayManage(ctx, branchIds) && !outside.has(r.id),
    };
    // A fee the caller cannot read is left out, never shown as "no fee".
    if (fees && branchIds.some((b) => feeBranches.has(b))) view.feeVnd = fees.get(r.id) ?? null;
    return view;
  });
}

/** One fee per course: the amount of any offered branch the caller may read (RLS). */
async function readFees(tx: Tx, tenantId: string, courseId?: string): Promise<Map<string, number>> {
  const rows = await tx
    .select({ courseId: courseFee.courseId, feeVnd: courseFee.feeVnd })
    .from(courseFee)
    .where(and(eq(courseFee.tenantId, tenantId), courseId ? eq(courseFee.courseId, courseId) : undefined));
  return new Map(rows.map((r) => [r.courseId, r.feeVnd]));
}

/** Owner: every course. Branch manager: a course offered only at their branches (row 30). */
function mayManage(ctx: PermissionContext, branchIds: readonly string[]): boolean {
  if (!can(ctx, "write", "courses")) return false;
  if (ctx.role === "owner") return true;
  return branchIds.length > 0 && branchIds.every((b) => can(ctx, "write", "courses", b));
}

/**
 * Branch manager only: the courses that still have a class at a branch outside their list (a
 * course withdrawn from a branch keeps its running classes). app_can_manage_course() refuses
 * them those courses (0024), so the screen must not offer the edit.
 */
async function coursesWithClassOutside(tx: Tx, ctx: PermissionContext, courseIds: string[]): Promise<Set<string>> {
  if (ctx.role !== "branch_manager" || courseIds.length === 0) return new Set();
  const out = new Set<string>();
  for (const id of courseIds) {
    const [r] = (await tx.execute(sql`select app_course_has_class_outside(${id}::uuid) as outside`)) as unknown as { outside: boolean }[];
    if (r.outside) out.add(id);
  }
  return out;
}

/** Throws ForbiddenError (403, audited) unless the user may manage courses at every branch. */
function authorizeBranches(ctx: PermissionContext, branchIds: readonly string[], courseId?: string) {
  authorize(ctx, "write", "courses", null, { entity: { type: "course", id: courseId } });
  for (const b of branchIds) authorize(ctx, "write", "courses", b, { entity: { type: "course", id: courseId } });
}

/** Every branch of the center with its status (all staff may read branches). */
async function branchStatuses(tx: Tx, tenantId: string): Promise<Map<string, string>> {
  const rows = await tx.select({ id: branch.id, status: branch.status }).from(branch).where(eq(branch.tenantId, tenantId));
  return new Map(rows.map((r) => [r.id, r.status]));
}

/** A course can be newly offered only at an active branch of the center. */
async function activeBranches(tx: Tx, tenantId: string, ids: string[]): Promise<boolean> {
  const statuses = await branchStatuses(tx, tenantId);
  return ids.every((id) => statuses.get(id) === "active");
}

const isUniqueName = (e: unknown) => {
  const err = e as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
  const c = err.cause ?? err;
  return c.code === "23505" && c.constraint_name === "course_tenant_name_key";
};

export type CourseDeps = { tx: Tx; request?: AuditRequest };

/** Adds a course and offers it at the chosen branches; the owner may set its fee too. */
export async function createCourse(deps: CourseDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "courses", null, { entity: { type: "course" } });
  const parsed = courseInputSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const branchIds = [...new Set(input.branchIds)];
  authorizeBranches(ctx, branchIds);
  const feeVnd = input.feeVnd ?? null;
  if (feeVnd !== null) authorize(ctx, "write", "course_fees", null, { entity: { type: "course" } });
  if (!(await activeBranches(deps.tx, ctx.tenantId, branchIds))) return fail("validation.invalid", { fields: { branchIds: "validation.invalid" } });

  const { tx } = deps;
  let id: string;
  try {
    // A savepoint, so a duplicate name answers a field error instead of failing the request.
    id = await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(course)
        .values({
          tenantId: ctx.tenantId,
          name: input.name,
          level: input.level,
          billingUnit: input.billingUnit,
          sessionCount: input.billingUnit === "sessions" ? input.length : null,
          monthCount: input.billingUnit === "months" ? input.length : null,
          sessionMinutes: input.sessionMinutes,
        })
        .returning({ id: course.id });
      // Same transaction as the course: a branch manager may offer their new course (row 30).
      await sp.insert(courseBranch).values(branchIds.map((b) => ({ tenantId: ctx.tenantId, courseId: row.id, branchId: b })));
      return row.id;
    });
  } catch (e) {
    if (isUniqueName(e)) return fail("courses.name_taken", { fields: { name: "courses.name_taken" } });
    throw e;
  }
  await writeAudit(tx, { action: "course.created", entityType: "course", entityId: id, metadata: { branchCount: branchIds.length }, request: deps.request });
  if (feeVnd !== null) await setFeeRows(deps, ctx, id, branchIds, null, feeVnd);
  return ok({ id });
}

async function setFeeRows(deps: CourseDeps, ctx: PermissionContext, courseId: string, branchIds: string[], oldFeeVnd: number | null, newFeeVnd: number) {
  if (branchIds.length > 0) {
    await deps.tx
      .insert(courseFee)
      .values(branchIds.map((b) => ({ tenantId: ctx.tenantId, courseId, branchId: b, feeVnd: newFeeVnd, updatedBy: ctx.userId })))
      .onConflictDoUpdate({
        target: [courseFee.tenantId, courseFee.courseId, courseFee.branchId],
        set: { feeVnd: newFeeVnd, updatedBy: ctx.userId, version: sql`${courseFee.version} + 1` },
      });
  }
  await writeAudit(deps.tx, {
    action: "course.fee_changed",
    entityType: "course",
    entityId: courseId,
    metadata: { oldFeeVnd, newFeeVnd },
    request: deps.request,
  });
}

/**
 * Edits a course (optimistic: `version` must match). A branch manager edits only a course
 * whose current and new branches are all theirs; only the owner changes the fee. The fee
 * field is ignored for other roles (their form has none).
 */
export async function updateCourse(deps: CourseDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "courses", null, { entity: { type: "course" } });
  const parsed = courseUpdateSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const { tx } = deps;

  const [current] = await tx
    .select()
    .from(course)
    .where(and(eq(course.tenantId, ctx.tenantId), eq(course.id, input.id)));
  if (!current) return fail("not_found");
  const currentBranches = (
    await tx
      .select({ branchId: courseBranch.branchId })
      .from(courseBranch)
      .where(and(eq(courseBranch.tenantId, ctx.tenantId), eq(courseBranch.courseId, current.id)))
  ).map((r) => r.branchId);
  // Offers at a closed branch cannot be chosen in the form (nor added), so they are kept as
  // they are: an edit never removes them by leaving them out.
  const statuses = await branchStatuses(tx, ctx.tenantId);
  const keptClosed = currentBranches.filter((b) => statuses.get(b) !== "active");
  const branchIds = [...new Set([...input.branchIds, ...keptClosed])];
  if (branchIds.length === 0) return fail("validation.invalid", { fields: { branchIds: "validation.invalid" } });
  // Owner: any course. Branch manager: the course's branches now and after must all be theirs.
  // A course offered nowhere is the owner's (row 30).
  if (ctx.role !== "owner" && currentBranches.length === 0) {
    throw new ForbiddenError({ ctx, action: "write", resource: "courses", reason: "branch", entity: { type: "course", id: current.id } });
  }
  authorizeBranches(ctx, [...new Set([...currentBranches, ...branchIds])], current.id);
  if ((await coursesWithClassOutside(tx, ctx, [current.id])).size > 0) {
    throw new ForbiddenError({ ctx, action: "write", resource: "courses", reason: "branch", entity: { type: "course", id: current.id } });
  }
  if (current.version !== input.version) return fail("conflict.stale");
  const added = branchIds.filter((b) => !currentBranches.includes(b));
  const removed = currentBranches.filter((b) => !branchIds.includes(b));
  if (!added.every((b) => statuses.get(b) === "active")) return fail("validation.invalid", { fields: { branchIds: "validation.invalid" } });

  const ownerFee = ctx.role === "owner" && can(ctx, "write", "course_fees");
  // Only the owner sets list prices (row 30): a fee sent by anyone else is refused, as on create.
  if (!ownerFee && input.feeVnd !== undefined && input.feeVnd !== null) {
    authorize(ctx, "write", "course_fees", null, { entity: { type: "course", id: current.id } });
  }
  const fees = await readFees(tx, ctx.tenantId, current.id);
  const oldFee = fees.get(current.id) ?? null;
  const newFee = ownerFee ? (input.feeVnd === undefined ? oldFee : input.feeVnd) : oldFee;
  if (ownerFee && oldFee !== null && newFee === null) return fail("validation.invalid", { fields: { feeVnd: "validation.invalid" } });

  const next = {
    name: input.name,
    level: input.level,
    billingUnit: input.billingUnit,
    sessionCount: input.billingUnit === "sessions" ? input.length : null,
    monthCount: input.billingUnit === "months" ? input.length : null,
    sessionMinutes: input.sessionMinutes,
    status: input.status,
  };
  const changed: CourseAuditField[] = [];
  for (const k of ["name", "level", "billingUnit", "sessionCount", "monthCount", "sessionMinutes", "status"] as const) {
    if (next[k] !== current[k]) changed.push(k);
  }
  if (added.length || removed.length) changed.push("branches");
  // One fee per course (row 30): only the owner, who sets the fee of every offer, changes where
  // a priced course is offered.
  if (!ownerFee && oldFee !== null && (added.length || removed.length)) {
    return fail("courses.offer_has_fee", { fields: { branchIds: "courses.offer_has_fee" } });
  }

  try {
    await tx.transaction(async (sp) => {
      {
        // Always bumps the version (also for a change of branches only), so two edits of one
        // course cannot both pass: the second matches no row and answers conflict.stale.
        const updated = await sp
          .update(course)
          .set({ ...next, version: sql`${course.version} + 1` })
          .where(and(eq(course.tenantId, ctx.tenantId), eq(course.id, current.id), eq(course.version, input.version)))
          .returning({ id: course.id });
        // 0 rows: someone else saved first (row-level security also answers a refused UPDATE
        // with 0 rows rather than an error).
        if (updated.length !== 1) throw new Refused();
      }
      if (removed.length) {
        // A fee belongs to its offer: the owner removes both.
        await sp.delete(courseFee).where(and(eq(courseFee.tenantId, ctx.tenantId), eq(courseFee.courseId, current.id), inArray(courseFee.branchId, removed)));
        const gone = await sp
          .delete(courseBranch)
          .where(and(eq(courseBranch.tenantId, ctx.tenantId), eq(courseBranch.courseId, current.id), inArray(courseBranch.branchId, removed)))
          .returning({ b: courseBranch.branchId });
        if (gone.length !== removed.length) throw new Refused();
      }
      if (added.length) {
        await sp.insert(courseBranch).values(added.map((b) => ({ tenantId: ctx.tenantId, courseId: current.id, branchId: b })));
      }
    });
  } catch (e) {
    // The map already allowed the branches, so 0 rows means another edit saved first (or the
    // database's own row-30 check disagrees, which also needs a reload).
    if (e instanceof Refused) {
      const [now] = await tx.select({ version: course.version }).from(course).where(and(eq(course.tenantId, ctx.tenantId), eq(course.id, current.id)));
      if (now && now.version !== input.version) return fail("conflict.stale");
      // Unchanged version: the database refused although the map allowed it (row 30).
      throw new ForbiddenError({ ctx, action: "write", resource: "courses", reason: "branch", entity: { type: "course", id: current.id } });
    }
    if (isUniqueName(e)) return fail("courses.name_taken", { fields: { name: "courses.name_taken" } });
    throw e;
  }
  if (changed.length) {
    await writeAudit(tx, { action: "course.updated", entityType: "course", entityId: current.id, metadata: { fields: changed }, request: deps.request });
  }
  // The fee follows every offered branch: new offers get it, a changed fee updates them all.
  if (ownerFee && newFee !== null && (newFee !== oldFee || added.length)) {
    if (newFee !== oldFee) await setFeeRows(deps, ctx, current.id, branchIds, oldFee, newFee);
    else {
      await tx
        .insert(courseFee)
        .values(added.map((b) => ({ tenantId: ctx.tenantId, courseId: current.id, branchId: b, feeVnd: newFee, updatedBy: ctx.userId })));
    }
  }
  return ok({ id: current.id });
}

class Refused extends Error {}

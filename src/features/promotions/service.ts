// Promotion setup (issue #110, slice D; architecture.md "Migrated: promotion setup"; defaults rows 36,
// 56, 126, 191-193). Rules:
// - Who: the owner reads, creates, edits, activates, withdraws and deletes; branch managers read and
//   draft promotions for their own branches (create, edit, delete a draft; never activate); accountants
//   read; sales read only the promotions that can be applied today (row 191); HR and teachers get 403
//   (ForbiddenError, audited by the entry point) before anything is parsed or looked up. The database
//   (migrations 0051, 0079) refuses the same things again.
// - AC2: a percent above 100 is refused by the form schema and `promotion_value_check`; an amount above a
//   course's list price by the deferred fee check, run here with `SET CONSTRAINTS ... IMMEDIATE` after the
//   last row so the error comes at the statement (23514 `promotion_amount_over_fee`).
// - AC3: nothing is stored or scheduled. A promotion's state is computed from the center's today
//   (`app_promotion_state`), so it leaves every quote when its end date passes or its uses run out.
// - "All branches" is saved as one row per open branch of the caller at saving time (row 126); "all
//   courses" is a flag (courses added later are included).
// - Runs in the caller's transaction (row-level security as the caller); never the system actor.
// - A row has a `version` (optimistic check): a stale change is `conflict.stale`.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { branch, course, promotion, promotionBranch, promotionCourse, type PromotionDiscountType, type PromotionKind, type PromotionState, type PromotionStatus, type Tx } from "@/db";
import { writeAudit, type AuditRequest, type PromotionAuditField } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { allowedBranchIdsFor, authorize, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import {
  applicableSchema,
  createPromotionSchema,
  deletePromotionSchema,
  fieldErrorsOf,
  listPromotionsSchema,
  statusChangeSchema,
  updatePromotionSchema,
  type PromotionBody,
} from "./form";

export type PromotionDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

type PgError = { code?: string; constraint_name?: string; constraint?: string; detail?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

/** A refusal that ends the work inside a savepoint (the savepoint rolls back; the answer is returned). */
class Abort extends Error {
  constructor(readonly result: { ok: false; error: { code: ErrorCode; fields?: Record<string, ErrorCode>; meta?: Record<string, string | number> } }) {
    super("aborted");
  }
}
const abort = (code: ErrorCode, extra: Parameters<typeof fail>[1] = {}): never => {
  throw new Abort(fail(code, extra));
};

const refuse = (ctx: PermissionContext, action: "read" | "write" = "write") => new ForbiddenError({ ctx, action, resource: "promotions", reason: "role" });

/** The database's refusals of a promotion, as answers. Throws ForbiddenError for row security (42501). */
async function mapPromotionError(tx: Tx, err: unknown, ctx: PermissionContext): Promise<Result<never> | null> {
  const c = pgError(err);
  const constraint = c.constraint_name ?? c.constraint;
  if (c.code === "42501") throw refuse(ctx);
  if (c.code === "23514") {
    switch (constraint) {
      case "promotion_amount_over_fee": {
        const m = /course_id=([0-9a-f-]{36}) branch_id=([0-9a-f-]{36})/.exec(c.detail ?? "");
        const meta: Record<string, string | number> = {};
        if (m) {
          const [c1] = await tx.select({ name: course.name }).from(course).where(eq(course.id, m[1]));
          const [b1] = await tx.select({ name: branch.name }).from(branch).where(eq(branch.id, m[2]));
          if (c1) meta.course = c1.name;
          if (b1) meta.branch = b1.name;
        }
        return fail("promotion.amount_over_fee", { fields: { amountVnd: "promotion.amount_over_fee" }, meta });
      }
      case "promotion_value_check":
        return fail("validation.invalid", { fields: { percentBp: "promotion.percent_over" } });
      case "promotion_valid_dates_check":
        return fail("validation.invalid", { fields: { validTo: "promotion.dates_invalid" } });
      case "promotion_usage_check":
        return fail("validation.invalid", { fields: { usageLimit: "promotion.usage_below_used" } });
      case "promotion_name_check":
        return fail("validation.invalid", { fields: { name: "validation.required" } });
      default:
        return fail("validation.invalid");
    }
  }
  if (c.code === "23503") {
    if (constraint === "promotion_course_course_fk") return fail("validation.invalid", { fields: { courseIds: "validation.invalid" } });
    if (constraint === "promotion_branch_branch_fk") return fail("validation.invalid", { fields: { branchIds: "validation.invalid" } });
    return fail("promotion.in_use");
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

export type PromotionItem = {
  id: string;
  name: string;
  kind: PromotionKind;
  /** Early renewal only (#112). */
  renewalWindowDays: number | null;
  status: PromotionStatus;
  /** What it is today in the center's time zone (computed by the database, nothing stored). */
  state: PromotionState;
  discountType: PromotionDiscountType;
  percentBp: number | null;
  amountVnd: number | null;
  allCourses: boolean;
  courses: { id: string; name: string }[];
  branches: { id: string; name: string }[];
  /** The promotion is offered at every open branch of the center ("all branches" on the form). */
  allBranches: boolean;
  validFrom: string;
  validTo: string | null;
  combinable: boolean;
  usageLimit: number | null;
  timesUsed: number;
  version: number;
  /** The caller may change its terms (owner; branch manager: own draft). */
  canEdit: boolean;
  /** Owner only: a draft or a withdrawn promotion. */
  canActivate: boolean;
  /** Owner only: an active promotion that is running or scheduled. */
  canWithdraw: boolean;
  /** Owner, or a branch manager for their own draft; never one that was used (withdraw it instead). */
  canDelete: boolean;
};

export type PromotionsScreen = {
  timeZone: string;
  /** Today in the center's time zone, for the form's default start date. */
  today: string;
  role: PermissionContext["role"];
  canCreate: boolean;
  /** Only an owner may save a promotion as active. */
  canActivate: boolean;
  /** The branches the caller may offer a promotion at (open ones). */
  branches: { id: string; name: string }[];
  courses: { id: string; name: string }[];
  promotions: PromotionItem[];
};

const STATE_ORDER: Record<PromotionState, number> = { active: 0, scheduled: 1, draft: 2, used_up: 3, expired: 4, withdrawn: 5 };

/**
 * The promotions the caller may read, with state and times used. Sales get only the promotions that can be
 * applied today (defaults row 191), never drafts; the database hides drafts from them anyway.
 */
export async function listPromotions(deps: PromotionDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PromotionsScreen>> {
  const { tx } = deps;
  authorize(ctx, "read", "promotions");
  const parsed = listPromotionsSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const branchFilter = parsed.data.branchId?.toLowerCase();
  if (branchFilter) authorize(ctx, "read", "promotions", branchFilter);
  const { today, timeZone } = await tenantToday(deps, ctx.tenantId);

  const stateExpr = sql<PromotionState>`app_promotion_state(${promotion.status}, ${promotion.validFrom}, ${promotion.validTo}, ${promotion.usageLimit}, ${promotion.timesUsed}, app_tenant_today())`;
  const conditions = [eq(promotion.tenantId, ctx.tenantId)];
  if (branchFilter) {
    conditions.push(sql`exists (select 1 from promotion_branch pb where pb.tenant_id = ${promotion.tenantId} and pb.promotion_id = ${promotion.id} and pb.branch_id = ${branchFilter}::uuid)`);
  }
  if (ctx.role === "sales") conditions.push(sql`${stateExpr} = 'active'`);
  if (parsed.data.state) conditions.push(sql`${stateExpr} = ${parsed.data.state}`);
  const rows = await tx
    .select({ p: promotion, state: stateExpr })
    .from(promotion)
    .where(and(...conditions))
    .orderBy(asc(promotion.validTo), asc(promotion.name), asc(promotion.id));

  const ids = rows.map((r) => r.p.id);
  const branchRows = ids.length
    ? await tx
        .select({ promotionId: promotionBranch.promotionId, id: branch.id, name: branch.name })
        .from(promotionBranch)
        .innerJoin(branch, and(eq(branch.tenantId, promotionBranch.tenantId), eq(branch.id, promotionBranch.branchId)))
        .where(inArray(promotionBranch.promotionId, ids))
        .orderBy(asc(branch.name))
    : [];
  const courseRows = ids.length
    ? await tx
        .select({ promotionId: promotionCourse.promotionId, id: course.id, name: course.name })
        .from(promotionCourse)
        .innerJoin(course, and(eq(course.tenantId, promotionCourse.tenantId), eq(course.id, promotionCourse.courseId)))
        .where(inArray(promotionCourse.promotionId, ids))
        .orderBy(asc(course.name))
    : [];
  const openBranches = await tx.select({ id: branch.id, name: branch.name }).from(branch).where(and(eq(branch.tenantId, ctx.tenantId), eq(branch.status, "active"))).orderBy(asc(branch.name));
  const openIds = new Set(openBranches.map((b) => b.id));
  const byPromotion = <T extends { promotionId: string }>(list: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of list) m.set(r.promotionId, [...(m.get(r.promotionId) ?? []), r]);
    return m;
  };
  const branchesOf = byPromotion(branchRows);
  const coursesOf = byPromotion(courseRows);

  const isOwner = ctx.role === "owner";
  const isManager = ctx.role === "branch_manager";
  const promotions: PromotionItem[] = rows.map(({ p, state }) => {
    const branches = (branchesOf.get(p.id) ?? []).map((b) => ({ id: b.id, name: b.name }));
    const mine = isManager && p.status === "draft" && branches.length > 0 && branches.every((b) => ctx.branchIds.includes(b.id));
    return {
      id: p.id,
      name: p.name,
      kind: p.kind,
      renewalWindowDays: p.renewalWindowDays,
      status: p.status,
      state,
      discountType: p.discountType,
      percentBp: p.percentBp,
      amountVnd: p.amountVnd,
      allCourses: p.allCourses,
      courses: (coursesOf.get(p.id) ?? []).map((c) => ({ id: c.id, name: c.name })),
      branches,
      allBranches: openIds.size > 0 && [...openIds].every((id) => branches.some((b) => b.id === id)),
      validFrom: p.validFrom,
      validTo: p.validTo,
      combinable: p.combinable,
      usageLimit: p.usageLimit,
      timesUsed: p.timesUsed,
      version: p.version,
      canEdit: p.status !== "withdrawn" && (isOwner || mine),
      canActivate: isOwner && (p.status === "draft" || p.status === "withdrawn"),
      canWithdraw: isOwner && p.status === "active" && (state === "active" || state === "scheduled"),
      canDelete: (isOwner || mine) && p.timesUsed === 0,
    };
  });
  promotions.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);

  const writeIds = new Set(allowedBranchIdsFor(ctx, "write", "promotions"));
  const canCreate = writeIds.size > 0;
  const formBranches = openBranches.filter((b) => writeIds.has(b.id));
  const formCourses = canCreate
    ? await tx.select({ id: course.id, name: course.name }).from(course).where(and(eq(course.tenantId, ctx.tenantId), eq(course.status, "active"))).orderBy(asc(course.name))
    : [];
  return ok({ timeZone, today, role: ctx.role, canCreate, canActivate: isOwner, branches: formBranches, courses: formCourses, promotions });
}

export type ApplicablePromotion = {
  promotionId: string;
  name: string;
  kind: PromotionKind;
  discountType: PromotionDiscountType;
  percentBp: number | null;
  amountVnd: number | null;
  allCourses: boolean;
  combinable: boolean;
  validFrom: string;
  validTo: string | null;
  usageLimit: number | null;
  timesUsed: number;
};

/**
 * The promotions that may be applied today at a branch, for a course or any course (#110 AC3; for the price
 * calculator, #111): `app_promotions_applicable`, which hides expired, used up, scheduled, withdrawn and draft
 * promotions without anyone acting. Every kind is returned (sibling and early-renewal carry conditions #112
 * checks). Empty for a branch outside the caller's branches and for roles that read no promotion.
 */
export async function listApplicablePromotions(deps: PromotionDeps, ctx: PermissionContext, raw: unknown): Promise<Result<ApplicablePromotion[]>> {
  const { tx } = deps;
  const parsed = applicableSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const branchId = parsed.data.branchId.toLowerCase();
  authorize(ctx, "read", "promotions", branchId);
  const courseId = parsed.data.courseId ? parsed.data.courseId.toLowerCase() : null;
  const rows = (await tx.execute(sql`select * from app_promotions_applicable(${branchId}::uuid, ${courseId}::uuid)`)) as unknown as {
    promotion_id: string;
    name: string;
    kind: PromotionKind;
    discount_type: PromotionDiscountType;
    percent_bp: number | null;
    amount_vnd: string | number | null;
    all_courses: boolean;
    combinable: boolean;
    valid_from: string;
    valid_to: string | null;
    usage_limit: number | null;
    times_used: number;
  }[];
  return ok(
    rows.map((r) => ({
      promotionId: r.promotion_id,
      name: r.name,
      kind: r.kind,
      discountType: r.discount_type,
      percentBp: r.percent_bp,
      amountVnd: r.amount_vnd === null ? null : Number(r.amount_vnd),
      allCourses: r.all_courses,
      combinable: r.combinable,
      validFrom: String(r.valid_from).slice(0, 10),
      validTo: r.valid_to === null ? null : String(r.valid_to).slice(0, 10),
      usageLimit: r.usage_limit,
      timesUsed: r.times_used,
    })),
  );
}

// ---------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------

type PromotionRow = typeof promotion.$inferSelect;
type Terms = { branchIds: string[]; courseIds: string[] };

/** The branches a body offers the promotion at: its list, or "all" = the caller's open branches. */
async function resolveBranches(tx: Tx, ctx: PermissionContext, body: PromotionBody): Promise<string[]> {
  const writable = allowedBranchIdsFor(ctx, "write", "promotions");
  if (body.allBranches) {
    if (writable.length === 0) return [];
    const open = await tx.select({ id: branch.id }).from(branch).where(and(eq(branch.tenantId, ctx.tenantId), eq(branch.status, "active"), inArray(branch.id, writable)));
    return open.map((b) => b.id).sort();
  }
  const ids = [...new Set(body.branchIds.map((b) => b.toLowerCase()))];
  // A branch outside the caller's branches is a refusal (403, audited), as for every branch-scoped write.
  for (const b of ids) authorize(ctx, "write", "promotions", b);
  return ids.sort();
}

const courseIdsOf = (body: PromotionBody): string[] => (body.allCourses ? [] : [...new Set(body.courseIds.map((c) => c.toLowerCase()))].sort());

const termsAudit = (p: Pick<PromotionRow, "status" | "kind" | "renewalWindowDays" | "discountType" | "percentBp" | "amountVnd" | "allCourses" | "validFrom" | "validTo" | "combinable" | "usageLimit">, t: Terms) => ({
  status: p.status,
  kind: p.kind,
  renewalWindowDays: p.renewalWindowDays,
  discountType: p.discountType,
  percentBp: p.percentBp,
  amountVnd: p.amountVnd,
  allCourses: p.allCourses,
  courseCount: t.courseIds.length,
  branchIds: t.branchIds,
  validFrom: p.validFrom,
  validTo: p.validTo,
  combinable: p.combinable,
  usageLimit: p.usageLimit,
});

async function insertChildren(tx: Tx, ctx: PermissionContext, promotionId: string, terms: Terms) {
  if (terms.branchIds.length) await tx.insert(promotionBranch).values(terms.branchIds.map((branchId) => ({ tenantId: ctx.tenantId, promotionId, branchId })));
  if (terms.courseIds.length) await tx.insert(promotionCourse).values(terms.courseIds.map((courseId) => ({ tenantId: ctx.tenantId, promotionId, courseId })));
}

/** Runs the deferred fee check now, so a refusal is raised here (inside the caller's savepoint). */
const checkFeesNow = (tx: Tx) => tx.execute(sql`SET CONSTRAINTS promotion_amount_within_fees IMMEDIATE`);

async function loadTerms(tx: Tx, ctx: PermissionContext, id: string): Promise<Terms> {
  const b = await tx.select({ id: promotionBranch.branchId }).from(promotionBranch).where(and(eq(promotionBranch.tenantId, ctx.tenantId), eq(promotionBranch.promotionId, id)));
  const c = await tx.select({ id: promotionCourse.courseId }).from(promotionCourse).where(and(eq(promotionCourse.tenantId, ctx.tenantId), eq(promotionCourse.promotionId, id)));
  return { branchIds: b.map((x) => x.id).sort(), courseIds: c.map((x) => x.id).sort() };
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** A branch manager may touch only a draft whose branches are all theirs (the database says the same). */
function managerMayTouch(ctx: PermissionContext, row: PromotionRow, terms: Terms): boolean {
  if (ctx.role === "owner") return true;
  return ctx.role === "branch_manager" && row.status === "draft" && terms.branchIds.length > 0 && terms.branchIds.every((b) => ctx.branchIds.includes(b));
}

export type PromotionSaved = { promotionId: string; version: number };

/** AC1, AC2, AC4: the owner creates a draft or an active promotion; a branch manager a draft for their branches. */
export async function createPromotion(deps: PromotionDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PromotionSaved>> {
  const { tx } = deps;
  authorize(ctx, "write", "promotions");
  const parsed = createPromotionSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrorsOf(parsed.error) });
  const { status, body } = parsed.data;
  // Only the owner makes a promotion active; a branch manager's promotion is a draft (AC4).
  if (status === "active" && ctx.role !== "owner") throw refuse(ctx);
  const branchIds = await resolveBranches(tx, ctx, body);
  if (branchIds.length === 0) return fail("validation.invalid", { fields: { branchIds: "promotion.branches_required" } });
  const terms: Terms = { branchIds, courseIds: courseIdsOf(body) };
  try {
    return await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(promotion)
        .values({
          tenantId: ctx.tenantId,
          name: body.name,
          kind: body.kind,
          renewalWindowDays: body.kind === "early_renewal" ? body.renewalWindowDays : null,
          discountType: body.discountType,
          percentBp: body.discountType === "percent" ? body.percentBp : null,
          amountVnd: body.discountType === "amount" ? body.amountVnd : null,
          allCourses: body.allCourses,
          validFrom: body.validFrom,
          validTo: body.validTo,
          combinable: body.combinable,
          usageLimit: body.usageLimit,
          status,
        })
        .returning();
      await insertChildren(sp, ctx, row.id, terms);
      await checkFeesNow(sp);
      await writeAudit(sp, { action: "promotion.created", entityType: "promotion", entityId: row.id, metadata: termsAudit(row, terms), request: deps.request });
      return ok({ promotionId: row.id, version: row.version });
    });
  } catch (err) {
    if (err instanceof Abort) return err.result;
    const mapped = await mapPromotionError(tx, err, ctx);
    if (mapped) return mapped;
    throw err;
  }
}

async function loadRow(tx: Tx, id: string): Promise<PromotionRow | null> {
  const [row] = await tx.select().from(promotion).where(eq(promotion.id, id));
  return row ?? null;
}

/** Edits the terms of a promotion (owner; a branch manager's own draft). Branch and course rows are replaced. */
export async function updatePromotion(deps: PromotionDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PromotionSaved>> {
  const { tx } = deps;
  authorize(ctx, "write", "promotions");
  const parsed = updatePromotionSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrorsOf(parsed.error) });
  const { promotionId, version, body } = parsed.data;
  const id = promotionId.toLowerCase();
  const row = await loadRow(tx, id);
  if (!row) return fail("not_found");
  const before = await loadTerms(tx, ctx, id);
  if (!managerMayTouch(ctx, row, before)) throw refuse(ctx);
  if (row.status === "withdrawn") return fail("promotion.not_editable");
  // The kind and the window decide who qualifies: changed only while nothing is offered yet (#112).
  const nextWindow = body.kind === "early_renewal" ? body.renewalWindowDays : null;
  if (row.status !== "draft" && (body.kind !== row.kind || nextWindow !== row.renewalWindowDays)) return fail("promotion.not_editable");
  if (row.version !== version) return fail("conflict.stale");
  if (body.usageLimit !== null && body.usageLimit < row.timesUsed) return fail("validation.invalid", { fields: { usageLimit: "promotion.usage_below_used" } });
  const branchIds = await resolveBranches(tx, ctx, body);
  if (branchIds.length === 0) return fail("validation.invalid", { fields: { branchIds: "promotion.branches_required" } });
  const after: Terms = { branchIds, courseIds: courseIdsOf(body) };

  const next = {
    name: body.name,
    kind: body.kind,
    renewalWindowDays: nextWindow,
    discountType: body.discountType,
    percentBp: body.discountType === "percent" ? body.percentBp : null,
    amountVnd: body.discountType === "amount" ? body.amountVnd : null,
    allCourses: body.allCourses,
    validFrom: body.validFrom,
    validTo: body.validTo,
    combinable: body.combinable,
    usageLimit: body.usageLimit,
  };
  const fields: PromotionAuditField[] = [];
  if (next.name !== row.name) fields.push("name");
  if (next.kind !== row.kind) fields.push("kind");
  if (next.renewalWindowDays !== row.renewalWindowDays) fields.push("renewalWindowDays");
  if (next.discountType !== row.discountType) fields.push("discountType");
  if (next.percentBp !== row.percentBp || next.amountVnd !== row.amountVnd) fields.push("value");
  if (next.allCourses !== row.allCourses || !sameList(after.courseIds, before.courseIds)) fields.push("courses");
  if (!sameList(after.branchIds, before.branchIds)) fields.push("branches");
  if (next.validFrom !== row.validFrom) fields.push("validFrom");
  if (next.validTo !== row.validTo) fields.push("validTo");
  if (next.combinable !== row.combinable) fields.push("combinable");
  if (next.usageLimit !== row.usageLimit) fields.push("usageLimit");
  if (fields.length === 0) return ok({ promotionId: id, version: row.version });

  try {
    return await tx.transaction(async (sp) => {
      const [saved] = await sp
        .update(promotion)
        .set({ ...next, version: sql`${promotion.version} + 1` })
        .where(and(eq(promotion.id, id), eq(promotion.version, version)))
        .returning();
      if (!saved) return abort("conflict.stale");
      if (fields.includes("branches")) await sp.delete(promotionBranch).where(and(eq(promotionBranch.tenantId, ctx.tenantId), eq(promotionBranch.promotionId, id)));
      if (fields.includes("courses")) await sp.delete(promotionCourse).where(and(eq(promotionCourse.tenantId, ctx.tenantId), eq(promotionCourse.promotionId, id)));
      await insertChildren(sp, ctx, id, { branchIds: fields.includes("branches") ? after.branchIds : [], courseIds: fields.includes("courses") ? after.courseIds : [] });
      await checkFeesNow(sp);
      await writeAudit(sp, {
        action: "promotion.updated",
        entityType: "promotion",
        entityId: id,
        metadata: { ...termsAudit(saved, after), fields, version: saved.version },
        request: deps.request,
      });
      return ok({ promotionId: id, version: saved.version });
    });
  } catch (err) {
    if (err instanceof Abort) return err.result;
    const mapped = await mapPromotionError(tx, err, ctx);
    if (mapped) return mapped;
    throw err;
  }
}

/** The owner's status changes: a stale or wrong-state request is an answer, a non-owner a refusal. */
async function changeStatus(deps: PromotionDeps, ctx: PermissionContext, raw: unknown, to: "active" | "withdrawn"): Promise<Result<PromotionSaved>> {
  const { tx } = deps;
  authorize(ctx, "write", "promotions");
  // Activation and withdrawal are the owner's alone (AC4); the database refuses a branch manager too.
  if (ctx.role !== "owner") throw refuse(ctx);
  const parsed = statusChangeSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const id = parsed.data.promotionId.toLowerCase();
  const row = await loadRow(tx, id);
  if (!row) return fail("not_found");
  if (row.version !== parsed.data.version) return fail("conflict.stale");
  if (to === "active") {
    if (row.status === "active") return fail("promotion.status_unchanged");
    const { today } = await tenantToday(deps, ctx.tenantId);
    if (row.validTo !== null && row.validTo < today) return fail("promotion.ended_before_today");
  } else if (row.status !== "active") {
    return fail("promotion.status_unchanged");
  }
  try {
    return await tx.transaction(async (sp) => {
      const [saved] = await sp
        .update(promotion)
        .set({ status: to, version: sql`${promotion.version} + 1` })
        .where(and(eq(promotion.id, id), eq(promotion.version, row.version)))
        .returning();
      if (!saved) return abort("conflict.stale");
      // Activation re-checks the amount against today's list prices (defaults row 193). Withdrawal
      // never does: the trigger ignores a status change that is not into 'active', so a promotion
      // whose course fee was cut below its amount can still be withdrawn.
      if (to === "active") await checkFeesNow(sp);
      await writeAudit(sp, {
        action: to === "active" ? "promotion.activated" : "promotion.withdrawn",
        entityType: "promotion",
        entityId: id,
        metadata: to === "active" ? { previousStatus: row.status, timesUsed: saved.timesUsed, version: saved.version } : { timesUsed: saved.timesUsed, version: saved.version },
        request: deps.request,
      });
      return ok({ promotionId: id, version: saved.version });
    });
  } catch (err) {
    if (err instanceof Abort) return err.result;
    const mapped = await mapPromotionError(tx, err, ctx);
    if (mapped) return mapped;
    throw err;
  }
}

/** AC4: only the owner activates a draft (or a withdrawn promotion). */
export const activatePromotion = (deps: PromotionDeps, ctx: PermissionContext, raw: unknown) => changeStatus(deps, ctx, raw, "active");
/** The owner ends a promotion early; it stays for history and is no longer applied. */
export const withdrawPromotion = (deps: PromotionDeps, ctx: PermissionContext, raw: unknown) => changeStatus(deps, ctx, raw, "withdrawn");

/** Deletes a promotion nobody used (owner; a branch manager's own draft). A used one is `promotion.in_use`: withdraw it. */
export async function deletePromotion(deps: PromotionDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ promotionId: string }>> {
  const { tx } = deps;
  authorize(ctx, "write", "promotions");
  const parsed = deletePromotionSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const id = parsed.data.promotionId.toLowerCase();
  const row = await loadRow(tx, id);
  if (!row) return fail("not_found");
  const terms = await loadTerms(tx, ctx, id);
  if (!managerMayTouch(ctx, row, terms)) throw refuse(ctx);
  if (row.version !== parsed.data.version) return fail("conflict.stale");
  if (row.timesUsed > 0) return fail("promotion.in_use");
  try {
    return await tx.transaction(async (sp) => {
      const [gone] = await sp.delete(promotion).where(and(eq(promotion.id, id), eq(promotion.version, row.version))).returning({ id: promotion.id });
      if (!gone) return abort("conflict.stale");
      await writeAudit(sp, {
        action: "promotion.deleted",
        entityType: "promotion",
        entityId: id,
        metadata: { status: row.status, discountType: row.discountType, percentBp: row.percentBp, amountVnd: row.amountVnd, timesUsed: row.timesUsed },
        request: deps.request,
      });
      return ok({ promotionId: id });
    });
  } catch (err) {
    if (err instanceof Abort) return err.result;
    const mapped = await mapPromotionError(tx, err, ctx);
    if (mapped) return mapped;
    throw err;
  }
}

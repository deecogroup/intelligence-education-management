// Commission rules (issue #151, slice D; architecture.md "Migrated: commission rule preview";
// defaults rows 9, 36, 66, 140, 143, 144). Rules:
// - Who (AC4): the owner adds, ends and deletes rules (permission map `commission_rules`, database:
//   commission_rule_* policies); accountants and branch managers read the rules of their branches;
//   sales read only when `commission.sales_see_rules` is on (authorizeCommissionRules); HR and teachers
//   get 403 (audited by the entry point) before anything is looked up. A branch of another center or
//   outside the user's branches is refused the same way.
// - AC1: a rule is one row per branch ("all branches" writes one row per branch in one transaction, one
//   audit entry per row): percent of each payment, a fixed amount per enrolment, or a tier set (every
//   tier from the same month). Optional filters: one course, new or renewal enrolment.
// - AC3 (defaults row 143): a change is a new rule from a chosen month plus an end month on the old one;
//   the month may be the current one, never earlier. A rule is immutable but for its end month
//   (commission_rule_guard), and a rule a commission line or statement uses cannot be deleted, so
//   commission already worked out keeps the rate it used.
// - AC2: previewCommission shows what each rule of the branch would pay on a sample payment. The amounts
//   come from app_commission_preview (the accrual job's own functions); nothing is calculated here.
//   The owner may preview a rule before saving it: it is written in a savepoint that is rolled back.
import { and, asc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { branch, commissionRule, course, courseBranch, type CommissionEnrolmentKind, type CommissionRuleKind, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { allowedBranchIdsFor, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/features/students/service";
import { authorizeCommissionRules } from "./access";
import {
  addMonths,
  createRulesSchema,
  deleteRuleSchema,
  endRuleSchema,
  listRulesSchema,
  monthOf,
  previewSchema,
  type RuleBody,
} from "./form";

export type CommissionRuleDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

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
  constructor(readonly result: { ok: false; error: { code: ErrorCode; fields?: Record<string, ErrorCode>; meta?: Record<string, string | number> } }) {
    super("aborted");
  }
}
const abort = (code: ErrorCode, extra: Parameters<typeof fail>[1] = {}): never => {
  throw new Abort(fail(code, extra));
};

function invalid(error: { issues: { path: PropertyKey[]; message: string }[] }) {
  const fields: Record<string, ErrorCode> = {};
  for (const i of error.issues) {
    const key = i.path.map(String).join(".");
    if (key && !fields[key] && /^(commission_rule\.[a-z_]+|validation\.[a-z_]+)$/.test(i.message)) fields[key] = i.message as ErrorCode;
  }
  return fail("validation.invalid", { fields });
}

/** The database's refusals of a rule, as answers. Throws ForbiddenError (via `refuse`) for a refused role or branch. */
function mapRuleError(err: unknown, refuse: () => ForbiddenError): Result<never> | null {
  const c = pgError(err);
  if (c.code === "23505") return fail("commission_rule.duplicate");
  if (c.code === "23503") return fail(c.constraint_name === "commission_rule_course_fk" ? "commission_rule.course_not_at_branch" : "commission_rule.in_use");
  if (c.code === "23514") return fail(c.constraint_name === "commission_rule_immutable" ? "commission_rule.immutable" : "validation.invalid");
  if (c.code === "22023") return fail("validation.invalid");
  if (c.code === "42501") throw refuse();
  return null;
}

const refuser = (ctx: PermissionContext, action: "read" | "write", branchId: string | null) => () =>
  new ForbiddenError({ ctx, action, resource: "commission_rules", branchId, reason: "role" });

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

export type RulePhase = "upcoming" | "current" | "ended";

export type RuleItem = {
  id: string;
  branchId: string;
  kind: CommissionRuleKind;
  courseId: string | null;
  courseName: string | null;
  enrolmentKind: CommissionEnrolmentKind;
  percentBp: number | null;
  amountVnd: number | null;
  thresholdVnd: number | null;
  /** First day of the first month it applies. */
  fromMonth: string;
  /** First day of the last month it applies; null = open-ended. */
  toMonth: string | null;
  version: number;
  phase: RulePhase;
  /** A commission line or statement uses it (it can only be ended). */
  inUse: boolean;
  /** The owner may delete it: unused and not started before the current month. */
  canDelete: boolean;
  /** The owner may end it: not already ended before the current month. */
  canEnd: boolean;
};

export type RulesScreen = {
  /** First day of the current month in the center's time zone. */
  currentMonth: string;
  timeZone: string;
  canEdit: boolean;
  includeEnded: boolean;
  branches: { id: string; name: string }[];
  /** Courses open at the branches shown, for the course filter. */
  courses: { id: string; name: string; branchIds: string[] }[];
  rules: RuleItem[];
};

/** The rules of the user's branches (or one branch): current and upcoming, plus ended ones on request. */
export async function listCommissionRules(deps: CommissionRuleDeps, ctx: PermissionContext, raw: unknown): Promise<Result<RulesScreen>> {
  const { tx } = deps;
  await authorizeCommissionRules(tx, ctx, "read");
  const parsed = listRulesSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  let branchIds = allowedBranchIdsFor(ctx, "read", "commission_rules");
  if (parsed.data.branchId) {
    const b = parsed.data.branchId.toLowerCase();
    await authorizeCommissionRules(tx, ctx, "read", b);
    branchIds = [b];
  }
  const { today, timeZone } = await tenantToday(deps, ctx.tenantId);
  const currentMonth = monthOf(today);
  const includeEnded = parsed.data.includeEnded === true;
  const canEdit = ctx.role === "owner";
  if (branchIds.length === 0) return ok({ currentMonth, timeZone, canEdit, includeEnded, branches: [], courses: [], rules: [] });

  const branches = await tx.select({ id: branch.id, name: branch.name }).from(branch).where(inArray(branch.id, branchIds)).orderBy(asc(branch.name));
  const offers = await tx
    .select({ id: course.id, name: course.name, branchId: courseBranch.branchId })
    .from(courseBranch)
    .innerJoin(course, and(eq(course.tenantId, courseBranch.tenantId), eq(course.id, courseBranch.courseId)))
    .where(and(inArray(courseBranch.branchId, branchIds), eq(course.status, "active")))
    .orderBy(asc(course.name));
  const byCourse = new Map<string, { id: string; name: string; branchIds: string[] }>();
  for (const o of offers) {
    const entry = byCourse.get(o.id) ?? { id: o.id, name: o.name, branchIds: [] };
    entry.branchIds.push(o.branchId);
    byCourse.set(o.id, entry);
  }

  const used = sql<boolean>`exists (select 1 from commission_line l where l.percent_rule_id = ${commissionRule.id} or l.fixed_rule_id = ${commissionRule.id})
    or exists (select 1 from commission_statement s where s.tier_rule_id = ${commissionRule.id})`;
  const rows = await tx
    .select({ r: commissionRule, courseName: course.name, inUse: used })
    .from(commissionRule)
    .leftJoin(course, and(eq(course.tenantId, commissionRule.tenantId), eq(course.id, commissionRule.courseId)))
    .where(
      and(
        inArray(commissionRule.branchId, branchIds),
        includeEnded ? undefined : or(isNull(commissionRule.toMonth), gte(commissionRule.toMonth, currentMonth)),
      ),
    )
    .orderBy(asc(commissionRule.kind), asc(commissionRule.fromMonth), asc(commissionRule.thresholdVnd), asc(commissionRule.createdAt));
  const rules: RuleItem[] = rows.map(({ r, courseName, inUse }) => {
    const ended = r.toMonth !== null && r.toMonth < currentMonth;
    return {
      id: r.id,
      branchId: r.branchId,
      kind: r.kind,
      courseId: r.courseId,
      courseName: courseName ?? null,
      enrolmentKind: r.enrolmentKind,
      percentBp: r.percentBp,
      amountVnd: r.amountVnd,
      thresholdVnd: r.thresholdVnd,
      fromMonth: r.fromMonth,
      toMonth: r.toMonth,
      version: r.version,
      phase: ended ? "ended" : r.fromMonth > currentMonth ? "upcoming" : "current",
      inUse: inUse === true,
      canDelete: canEdit && inUse !== true && r.fromMonth >= currentMonth,
      canEnd: canEdit && !ended,
    };
  });
  return ok({ currentMonth, timeZone, canEdit, includeEnded, branches, courses: [...byCourse.values()], rules });
}

// ---------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------

type RuleRow = typeof commissionRule.$inferSelect;
const auditShape = (r: Pick<RuleRow, "kind" | "courseId" | "enrolmentKind" | "percentBp" | "amountVnd" | "thresholdVnd" | "fromMonth" | "toMonth">) => ({
  kind: r.kind,
  courseId: r.courseId,
  enrolmentKind: r.enrolmentKind,
  percentBp: r.percentBp,
  amountVnd: r.amountVnd,
  thresholdVnd: r.thresholdVnd,
  fromMonth: r.fromMonth,
  toMonth: r.toMonth,
});

async function writeEnded(tx: Tx, request: AuditRequest | undefined, r: RuleRow, toMonth: string) {
  await writeAudit(tx, {
    action: "commission_rule.ended",
    entityType: "commission_rule",
    entityId: r.id,
    branchId: r.branchId,
    metadata: { kind: r.kind, fromMonth: r.fromMonth, previousToMonth: r.toMonth, toMonth },
    request,
  });
}

/** Sets the end month of a rule (version-checked); false when it changed meanwhile. */
async function endRule(tx: Tx, request: AuditRequest | undefined, r: RuleRow, toMonth: string): Promise<boolean> {
  const [row] = await tx
    .update(commissionRule)
    .set({ toMonth, version: sql`${commissionRule.version} + 1` })
    .where(and(eq(commissionRule.id, r.id), eq(commissionRule.version, r.version)))
    .returning({ id: commissionRule.id });
  if (!row) return false;
  await writeEnded(tx, request, r, toMonth);
  return true;
}

const isUsed = async (tx: Tx, id: string): Promise<boolean> => {
  const [row] = await tx.execute<{ used: boolean }>(sql`select (exists (select 1 from commission_line l where l.percent_rule_id = ${id}::uuid or l.fixed_rule_id = ${id}::uuid)
    or exists (select 1 from commission_statement s where s.tier_rule_id = ${id}::uuid)) as used`);
  return row?.used === true;
};

async function deleteRow(tx: Tx, request: AuditRequest | undefined, r: RuleRow): Promise<boolean> {
  const [row] = await tx.delete(commissionRule).where(and(eq(commissionRule.id, r.id), eq(commissionRule.version, r.version))).returning({ id: commissionRule.id });
  if (!row) return false;
  await writeAudit(tx, {
    action: "commission_rule.deleted",
    entityType: "commission_rule",
    entityId: r.id,
    branchId: r.branchId,
    metadata: auditShape(r),
    request,
  });
  return true;
}

export type RulesCreated = { createdIds: string[]; endedIds: string[]; deletedIds: string[] };

type CreateInput = {
  branchIds: string[];
  fromMonth: string;
  replaceRuleIds?: string[];
  rule: RuleBody;
};

/**
 * The validated work of createCommissionRules, in the caller's transaction. `audit` is off only for the
 * preview draft (no request is attached); its writes, audit entries included, are rolled back with it.
 */
async function applyCreate(deps: CommissionRuleDeps, ctx: PermissionContext, input: CreateInput, audit: boolean): Promise<Result<RulesCreated>> {
  const { tx } = deps;
  const request = audit ? deps.request : undefined;
  const branchIds = [...new Set(input.branchIds.map((b) => b.toLowerCase()))];
  const fromMonth = input.fromMonth;
  for (const b of branchIds) await authorizeCommissionRules(tx, ctx, "write", b);

  // Defaults row 143: from the current month at the earliest; checked here, not in the database.
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (fromMonth < monthOf(today)) return fail("validation.invalid", { fields: { fromMonth: "commission_rule.month_in_past" } });

  const body = input.rule;
  if (body.kind === "tier_bonus") {
    const thresholds = new Set<number>();
    for (const [i, t] of body.tiers.entries()) {
      if ((t.percentBp === null) === (t.amountVnd === null)) return fail("validation.invalid", { fields: { [`tiers.${i}.percentBp`]: "validation.invalid" } });
      if (thresholds.has(t.thresholdVnd)) return fail("validation.invalid", { fields: { [`tiers.${i}.thresholdVnd`]: "commission_rule.duplicate" } });
      thresholds.add(t.thresholdVnd);
    }
  } else if (body.courseId) {
    const offered = await tx
      .select({ branchId: courseBranch.branchId })
      .from(courseBranch)
      .where(and(eq(courseBranch.courseId, body.courseId.toLowerCase()), inArray(courseBranch.branchId, branchIds)));
    if (new Set(offered.map((o) => o.branchId)).size !== branchIds.length) return fail("validation.invalid", { fields: { courseId: "commission_rule.course_not_at_branch" } });
  }

  const replaceIds = [...new Set((input.replaceRuleIds ?? []).map((id) => id.toLowerCase()))];
  const toReplace = replaceIds.length ? await tx.select().from(commissionRule).where(inArray(commissionRule.id, replaceIds)) : [];
  if (toReplace.length !== replaceIds.length) return fail("not_found");
  for (const r of toReplace) {
    // Only rules of the same kind at the branches written now can be replaced.
    if (r.kind !== body.kind || !branchIds.includes(r.branchId)) return fail("validation.invalid", { fields: { replaceRuleIds: "validation.invalid" } });
  }

  const refuse = refuser(ctx, "write", null);
  try {
    return await tx.transaction(async (sp) => {
      const endedIds: string[] = [];
      const deletedIds: string[] = [];
      const touched = new Set<string>();
      const endAt = addMonths(fromMonth, -1);

      const replace = async (r: RuleRow) => {
        touched.add(r.id);
        // Already over before the new rule starts: nothing to change.
        if (r.toMonth !== null && r.toMonth < fromMonth) return;
        if (r.fromMonth >= fromMonth) {
          // Starts the same month or later: it would end before it began, so it can only go when unused.
          if (await isUsed(sp, r.id)) abort("commission_rule.in_use");
          if (!(await deleteRow(sp, request, r))) abort("conflict.stale");
          deletedIds.push(r.id);
        } else {
          if (!(await endRule(sp, request, r, endAt))) abort("conflict.stale");
          endedIds.push(r.id);
        }
      };
      for (const r of toReplace) await replace(r);

      const rows: (typeof commissionRule.$inferInsert)[] = [];
      for (const b of branchIds) {
        if (body.kind === "tier_bonus") {
          // A tier set replaces the whole older one from its month: end the older open tiers the month before.
          const tiers = await sp.select().from(commissionRule).where(and(eq(commissionRule.branchId, b), eq(commissionRule.kind, "tier_bonus")));
          if (tiers.some((t) => t.fromMonth === fromMonth && !touched.has(t.id))) abort("commission_rule.duplicate");
          for (const t of tiers) {
            if (touched.has(t.id) || t.fromMonth >= fromMonth || (t.toMonth !== null && t.toMonth < fromMonth)) continue;
            touched.add(t.id);
            if (!(await endRule(sp, request, t, endAt))) abort("conflict.stale");
            endedIds.push(t.id);
          }
          for (const t of body.tiers) {
            rows.push({ tenantId: ctx.tenantId, branchId: b, kind: "tier_bonus", courseId: null, enrolmentKind: "any", percentBp: t.percentBp, amountVnd: t.amountVnd, thresholdVnd: t.thresholdVnd, fromMonth });
          }
        } else {
          rows.push({
            tenantId: ctx.tenantId,
            branchId: b,
            kind: body.kind,
            courseId: body.courseId ? body.courseId.toLowerCase() : null,
            enrolmentKind: body.enrolmentKind,
            percentBp: body.kind === "percent" ? body.percentBp : null,
            amountVnd: body.kind === "fixed_per_enrolment" ? body.amountVnd : null,
            thresholdVnd: null,
            fromMonth,
          });
        }
      }
      const created = await sp.insert(commissionRule).values(rows).returning();
      for (const r of created) {
        await writeAudit(sp, { action: "commission_rule.created", entityType: "commission_rule", entityId: r.id, branchId: r.branchId, metadata: auditShape(r), request });
      }
      return ok({ createdIds: created.map((r) => r.id), endedIds, deletedIds });
    });
  } catch (err) {
    if (err instanceof Abort) return err.result;
    const mapped = mapRuleError(err, refuse);
    if (mapped) return mapped;
    throw err;
  }
}

/** Adds a rule (or a tier set) at the chosen branches from the chosen month (AC1, AC3); the owner only. */
export async function createCommissionRules(deps: CommissionRuleDeps, ctx: PermissionContext, raw: unknown): Promise<Result<RulesCreated>> {
  await authorizeCommissionRules(deps.tx, ctx, "write");
  const parsed = createRulesSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  return applyCreate(deps, ctx, parsed.data, true);
}

/** Ends a rule from the chosen month on: its last month is the month before; the owner only. */
export async function endCommissionRule(deps: CommissionRuleDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ ruleId: string; version: number; toMonth: string }>> {
  const { tx } = deps;
  await authorizeCommissionRules(tx, ctx, "write");
  const parsed = endRuleSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const [r] = await tx.select().from(commissionRule).where(eq(commissionRule.id, parsed.data.ruleId.toLowerCase()));
  if (!r) return fail("not_found");
  await authorizeCommissionRules(tx, ctx, "write", r.branchId);
  if (r.version !== parsed.data.version) return fail("conflict.stale");
  const { today } = await tenantToday(deps, ctx.tenantId);
  const from = parsed.data.endsFromMonth;
  if (from < monthOf(today)) return fail("validation.invalid", { fields: { endsFromMonth: "commission_rule.month_in_past" } });
  const toMonth = addMonths(from, -1);
  if (toMonth < r.fromMonth) return fail("validation.invalid", { fields: { endsFromMonth: "commission_rule.end_before_start" } });
  // Only shorter: a rule already ended earlier is not lengthened (a new rule says "from month X" instead).
  if (r.toMonth !== null && toMonth >= r.toMonth) return fail("validation.invalid", { fields: { endsFromMonth: "validation.invalid" } });
  try {
    const done = await tx.transaction((sp) => endRule(sp, deps.request, r, toMonth));
    if (!done) return fail("conflict.stale");
    return ok({ ruleId: r.id, version: r.version + 1, toMonth });
  } catch (err) {
    const mapped = mapRuleError(err, refuser(ctx, "write", r.branchId));
    if (mapped) return mapped;
    throw err;
  }
}

/** Deletes a rule nothing uses and that has not started before the current month; the owner only. */
export async function deleteCommissionRule(deps: CommissionRuleDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ ruleId: string }>> {
  const { tx } = deps;
  await authorizeCommissionRules(tx, ctx, "write");
  const parsed = deleteRuleSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const [r] = await tx.select().from(commissionRule).where(eq(commissionRule.id, parsed.data.ruleId.toLowerCase()));
  if (!r) return fail("not_found");
  await authorizeCommissionRules(tx, ctx, "write", r.branchId);
  if (r.version !== parsed.data.version) return fail("conflict.stale");
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (r.fromMonth < monthOf(today) || (await isUsed(tx, r.id))) return fail("commission_rule.in_use");
  try {
    const done = await tx.transaction((sp) => deleteRow(sp, deps.request, r));
    return done ? ok({ ruleId: r.id }) : fail("conflict.stale");
  } catch (err) {
    const mapped = mapRuleError(err, refuser(ctx, "write", r.branchId));
    if (mapped) return mapped;
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Preview (AC2)
// ---------------------------------------------------------------------------------------------

export const PREVIEW_OUTCOMES = [
  "applies",
  "overridden",
  "other_course",
  "other_enrolment_kind",
  "not_first_payment",
  "older_tier_set",
  "no_revenue",
  "below_threshold",
  "lower_tier",
] as const;
export type PreviewOutcome = (typeof PREVIEW_OUTCOMES)[number];

export type PreviewLine = {
  ruleId: string;
  kind: CommissionRuleKind;
  courseId: string | null;
  enrolmentKind: CommissionEnrolmentKind;
  percentBp: number | null;
  amountVnd: number | null;
  thresholdVnd: number | null;
  fromMonth: string;
  toMonth: string | null;
  outcome: PreviewOutcome;
  /** What the rule would pay on the sample (`applies` and `overridden`); null otherwise. */
  commissionVnd: number | null;
  /** The rule is the unsaved draft being previewed. */
  draft: boolean;
};

type PreviewDbRow = {
  rule_id: string;
  kind: CommissionRuleKind;
  course_id: string | null;
  enrolment_kind: CommissionEnrolmentKind;
  percent_bp: number | null;
  amount_vnd: string | null;
  threshold_vnd: string | null;
  from_month: string;
  to_month: string | null;
  outcome: PreviewOutcome;
  commission_vnd: string | null;
};

const num = (v: string | null): number | null => (v === null ? null : Number(v));

/** One row per rule of the branch valid in the month, from app_commission_preview (in the order the function gives). */
async function queryPreview(tx: Tx, p: { branchId: string; month: string; courseId: string | null; enrolmentKind: string; amountVnd: number; firstPayment: boolean; monthRevenueVnd: number }): Promise<PreviewDbRow[]> {
  const rows = await tx.execute<PreviewDbRow>(sql`
    select p.rule_id, p.kind, p.course_id, p.enrolment_kind, r.percent_bp, r.amount_vnd::text as amount_vnd,
           r.threshold_vnd::text as threshold_vnd, p.from_month::text as from_month, p.to_month::text as to_month,
           p.outcome, p.commission_vnd::text as commission_vnd
    from app_commission_preview(${p.branchId}::uuid, ${p.month}::date, ${p.courseId}::uuid, ${p.enrolmentKind}::text,
                                ${p.amountVnd}::bigint, ${p.firstPayment}::boolean, ${p.monthRevenueVnd}::bigint)
         with ordinality as p(rule_id, kind, course_id, enrolment_kind, from_month, to_month, outcome, commission_vnd, ord)
    join commission_rule r on r.id = p.rule_id
    order by p.ord`);
  return [...rows] as PreviewDbRow[];
}

const lineOf = (r: PreviewDbRow, drafts: ReadonlySet<string>): PreviewLine => ({
  ruleId: r.rule_id,
  kind: r.kind,
  courseId: r.course_id,
  enrolmentKind: r.enrolment_kind,
  percentBp: r.percent_bp,
  amountVnd: num(r.amount_vnd),
  thresholdVnd: num(r.threshold_vnd),
  fromMonth: r.from_month,
  toMonth: r.to_month,
  outcome: r.outcome,
  commissionVnd: num(r.commission_vnd),
  draft: drafts.has(r.rule_id),
});

class PreviewDone extends Error {
  constructor(readonly rows: PreviewDbRow[], readonly drafts: Set<string>) {
    super("preview done");
  }
}

/**
 * AC2: what each rule of the branch would pay on a sample payment. Readers: everyone who may read the
 * rules of the branch. A `draft` (owner only) is written in a savepoint, previewed with the rules that
 * exist and rolled back: nothing is kept and nothing is audited.
 */
export async function previewCommission(deps: CommissionRuleDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ lines: PreviewLine[] }>> {
  const { tx } = deps;
  await authorizeCommissionRules(tx, ctx, "read");
  const parsed = previewSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { draft, ...sample } = parsed.data;
  const branchId = sample.branchId.toLowerCase();
  await authorizeCommissionRules(tx, ctx, "read", branchId);
  const [b] = await tx.select({ id: branch.id }).from(branch).where(eq(branch.id, branchId));
  if (!b) return fail("not_found");
  const params = { ...sample, branchId, courseId: sample.courseId ? sample.courseId.toLowerCase() : null };
  try {
    if (!draft) return ok({ lines: (await queryPreview(tx, params)).map((r) => lineOf(r, new Set())) });
    await authorizeCommissionRules(tx, ctx, "write", branchId);
    await tx.transaction(async (sp) => {
      const created = await applyCreate({ ...deps, tx: sp, request: undefined }, ctx, { ...draft, branchIds: [branchId] }, false);
      if (!created.ok) throw new Abort(created);
      throw new PreviewDone(await queryPreview(sp, params), new Set(created.data.createdIds));
    });
    return fail("internal");
  } catch (err) {
    if (err instanceof PreviewDone) return ok({ lines: err.rows.map((r) => lineOf(r, err.drafts)) });
    if (err instanceof Abort) return err.result;
    const mapped = mapRuleError(err, refuser(ctx, "read", branchId));
    if (mapped) return mapped;
    throw err;
  }
}


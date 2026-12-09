// Renewal rules of a course (issue #127 AC1; course detail -> "Renewal rule"). Contract:
// architecture.md §4 "Migrated: renewal list and renewal rules". Rules:
// - One rule per (course, branch) (`renewal_rule`, migration 0063): days before the end date for a
//   course sold by months, a sessions-left threshold for a course sold by sessions (a date may be
//   added: whichever comes first), and an optional next course offered at that branch. Saving for
//   several branches writes one row per branch in one transaction, each checked against that
//   branch's rights (owner: all; branch manager: their branches; HR, teachers, sales, accountant:
//   no write). The accountant and sales read.
// - Existing renewals keep their due date and next course: a rule change affects enrolments not
//   yet due. Deleting a rule does not touch renewals either.
// - Audit entries carry ids and numbers only (one per branch row).
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { branch, course, courseBranch, renewalRule, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { allowedBranchIdsFor, authorize, can, type PermissionContext } from "@/lib/permissions/map";
import { deleteRenewalRuleSchema, fieldErrors, saveRenewalRuleSchema } from "./form";
import type { RenewalRulesView } from "./types";

export type RenewalRuleDeps = { tx: Tx; request?: AuditRequest };

const entity = (id?: string) => ({ entity: { type: "course" as const, id } });
const invalid = (fields: Record<string, string>) => fail("validation.invalid", { fields: fields as Record<string, ErrorCode> });

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

/**
 * The course's rules, one entry per branch that offers it and the caller may read. `null`: no
 * such course, or none of its branches is one the caller reads (shown as not found). The next
 * course choices are the active courses offered at that branch.
 */
export async function getRenewalRules(tx: Tx, ctx: PermissionContext, courseId: string): Promise<RenewalRulesView | null> {
  authorize(ctx, "read", "renewal_rules", null, entity(courseId));
  const [c] = await tx
    .select({ id: course.id, name: course.name, billingUnit: course.billingUnit })
    .from(course)
    .where(and(eq(course.tenantId, ctx.tenantId), eq(course.id, courseId)));
  if (!c) return null;
  const readable = allowedBranchIdsFor(ctx, "read", "renewal_rules");
  if (readable.length === 0) return null;
  const offered = await tx
    .select({ branchId: courseBranch.branchId, branchName: branch.name })
    .from(courseBranch)
    .innerJoin(branch, and(eq(branch.tenantId, courseBranch.tenantId), eq(branch.id, courseBranch.branchId)))
    .where(and(eq(courseBranch.tenantId, ctx.tenantId), eq(courseBranch.courseId, courseId), inArray(courseBranch.branchId, readable)))
    .orderBy(asc(branch.name), asc(branch.id));
  if (offered.length === 0) return null;
  const branchIds = offered.map((o) => o.branchId);
  const [rules, options] = await Promise.all([
    tx
      .select()
      .from(renewalRule)
      .where(and(eq(renewalRule.tenantId, ctx.tenantId), eq(renewalRule.courseId, courseId), inArray(renewalRule.branchId, branchIds))),
    tx
      .select({ branchId: courseBranch.branchId, id: course.id, name: course.name })
      .from(courseBranch)
      .innerJoin(course, and(eq(course.tenantId, courseBranch.tenantId), eq(course.id, courseBranch.courseId)))
      .where(and(eq(courseBranch.tenantId, ctx.tenantId), inArray(courseBranch.branchId, branchIds), eq(course.status, "active")))
      .orderBy(asc(course.name), asc(course.id)),
  ]);
  return {
    courseId: c.id,
    courseName: c.name,
    billingUnit: c.billingUnit,
    branches: offered.map((o) => {
      const r = rules.find((x) => x.branchId === o.branchId);
      return {
        branchId: o.branchId,
        branchName: o.branchName,
        rule: r
          ? { id: r.id, version: r.version, daysBeforeEnd: r.daysBeforeEnd, sessionsLeftThreshold: r.sessionsLeftThreshold, nextCourseId: r.nextCourseId }
          : null,
        canEdit: can(ctx, "write", "renewal_rules", o.branchId),
        nextCourseOptions: options.filter((x) => x.branchId === o.branchId).map((x) => ({ id: x.id, name: x.name })),
      };
    }),
  };
}

/** Thrown inside the savepoint to undo every row when one branch fails. */
class RuleFailure extends Error {
  constructor(readonly result: Result<never>) {
    super("renewal rule refused");
  }
}

/**
 * Saves the rule for one or more branches of a course: one row per branch, in one transaction (a
 * failure for any branch writes nothing), one `renewal_rule.saved` per row. Refused with 403 and
 * nothing written when the caller may not write the rule at every named branch.
 */
export async function saveRenewalRule(deps: RenewalRuleDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ versions: Record<string, number> }>> {
  authorize(ctx, "write", "renewal_rules", null, entity());
  const parsed = saveRenewalRuleSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const courseId = input.courseId.toLowerCase();
  const branchIds = input.branchIds.map((b) => b.toLowerCase());
  // Every branch first: any refusal is a 403 and nothing is written.
  for (const b of branchIds) authorize(ctx, "write", "renewal_rules", b, entity(courseId));

  const { tx } = deps;
  const [c] = await tx
    .select({ id: course.id, billingUnit: course.billingUnit })
    .from(course)
    .where(and(eq(course.tenantId, ctx.tenantId), eq(course.id, courseId)));
  if (!c) return fail("not_found");

  // AC1 per billing unit, before the database.
  const { daysBeforeEnd, sessionsLeftThreshold } = input;
  if (c.billingUnit === "months") {
    if (sessionsLeftThreshold !== null) return invalid({ sessionsLeftThreshold: "validation.invalid" });
    if (daysBeforeEnd === null) return fail("renewals.rule_trigger_required", { fields: { daysBeforeEnd: "renewals.rule_trigger_required" } });
  } else if (sessionsLeftThreshold === null) {
    return fail("renewals.rule_trigger_required", { fields: { sessionsLeftThreshold: "renewals.rule_trigger_required" } });
  }
  const nextCourseId = input.nextCourseId?.toLowerCase() ?? null;
  const versions = Object.fromEntries(Object.entries(input.versions ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  for (const k of Object.keys(versions)) if (!branchIds.includes(k)) return invalid({ versions: "validation.invalid" });

  const existing = await tx
    .select()
    .from(renewalRule)
    .where(and(eq(renewalRule.tenantId, ctx.tenantId), eq(renewalRule.courseId, courseId), inArray(renewalRule.branchId, branchIds)));
  const names = await tx
    .select({ id: branch.id, name: branch.name })
    .from(branch)
    .where(and(eq(branch.tenantId, ctx.tenantId), inArray(branch.id, branchIds)));
  const nameOf = (id: string) => names.find((n) => n.id === id)?.name ?? "";

  try {
    const saved = await tx.transaction(async (sp) => {
      const out: Record<string, number> = {};
      for (const b of branchIds) {
        const row = existing.find((r) => r.branchId === b);
        // The screen's version must match the row it saw; a row that appeared or vanished since is stale too.
        if (row ? versions[b] !== row.version : versions[b] !== undefined) throw new RuleFailure(fail("conflict.stale"));
        let id: string;
        try {
          // Each row in its own savepoint: a refused row leaves the transaction usable to be undone.
          const done = await sp.transaction(async (row_sp) =>
            row
              ? row_sp
                  .update(renewalRule)
                  .set({ daysBeforeEnd, sessionsLeftThreshold, nextCourseId, version: sql`${renewalRule.version} + 1` })
                  .where(and(eq(renewalRule.tenantId, ctx.tenantId), eq(renewalRule.id, row.id), eq(renewalRule.version, row.version)))
                  .returning({ id: renewalRule.id, version: renewalRule.version })
              : row_sp
                  .insert(renewalRule)
                  .values({ tenantId: ctx.tenantId, branchId: b, courseId, daysBeforeEnd, sessionsLeftThreshold, nextCourseId })
                  .returning({ id: renewalRule.id, version: renewalRule.version }),
          );
          if (!done[0]) throw new RuleFailure(fail("conflict.stale"));
          id = done[0].id;
          out[b] = done[0].version;
        } catch (e) {
          if (e instanceof RuleFailure) throw e;
          const pg = pgError(e);
          if (pg.constraint_name === "renewal_rule_next_course_branch") {
            throw new RuleFailure(fail("renewals.next_course_not_offered", { fields: { nextCourseId: "renewals.next_course_not_offered" }, meta: { branch: nameOf(b) } }));
          }
          if (pg.code === "23503") throw new RuleFailure(fail("renewals.course_not_offered", { meta: { branch: nameOf(b) } }));
          // A rule created by someone else meanwhile.
          if (pg.code === "23505") throw new RuleFailure(fail("conflict.stale"));
          if (pg.constraint_name === "renewal_rule_trigger_check") throw new RuleFailure(fail("renewals.rule_trigger_required"));
          throw e;
        }
        await writeAudit(sp, {
          action: "renewal_rule.saved",
          entityType: "renewal_rule",
          entityId: id,
          branchId: b,
          metadata: { courseId, daysBeforeEnd, leftThreshold: sessionsLeftThreshold, nextCourseId, created: !row },
          request: deps.request,
        });
      }
      return out;
    });
    return ok({ versions: saved });
  } catch (e) {
    if (e instanceof RuleFailure) return e.result;
    throw e;
  }
}

/** Removes the rule of one branch (the owner or a branch manager of it). Renewals already created stay. */
export async function deleteRenewalRule(deps: RenewalRuleDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "renewal_rules", null, entity());
  const parsed = deleteRenewalRuleSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const courseId = input.courseId.toLowerCase();
  const branchId = input.branchId.toLowerCase();
  authorize(ctx, "write", "renewal_rules", branchId, entity(courseId));
  const { tx } = deps;
  const [row] = await tx
    .select()
    .from(renewalRule)
    .where(and(eq(renewalRule.tenantId, ctx.tenantId), eq(renewalRule.courseId, courseId), eq(renewalRule.branchId, branchId)));
  if (!row) return fail("not_found");
  if (row.version !== input.version) return fail("conflict.stale");
  const gone = await tx
    .delete(renewalRule)
    .where(and(eq(renewalRule.tenantId, ctx.tenantId), eq(renewalRule.id, row.id), eq(renewalRule.version, input.version)))
    .returning({ id: renewalRule.id });
  if (!gone[0]) return fail("conflict.stale");
  await writeAudit(tx, {
    action: "renewal_rule.deleted",
    entityType: "renewal_rule",
    entityId: row.id,
    branchId,
    metadata: { courseId, daysBeforeEnd: row.daysBeforeEnd, leftThreshold: row.sessionsLeftThreshold, nextCourseId: row.nextCourseId },
    request: deps.request,
  });
  return ok({ id: row.id });
}

// Referrals (issue #149, slice D; architecture.md "Migrated: referral rewards"; defaults rows 10, 142). Rules:
// - Who: the owner, branch managers, accountants and sales of the branch read; the owner, branch managers and
//   sales of the referred student's branch record a referral and correct its guardian while it is only
//   recorded; removing one is the owner's and the branch manager's (the database refuses sales with 0 rows).
//   HR and teachers get an audited 403 (ForbiddenError, thrown before anything is parsed).
// - A referral is recorded before the referred student's first payment (23514 `referral_student_paid`).
// - Nobody marks a reward: the reward job (src/jobs/referral-reward.ts) moves a referral to `rewarded`, creates
//   the voucher and the follow-up task. This file never writes `status`, `reward_*`, tasks or vouchers.
// - Audit: referral.* with ids, the reward kind and value; never a name, a phone or the voucher code.
// - Behind FEATURE_REFERRALS (the actions and pages answer not found while it is off).
import { and, asc, desc, eq, ilike, inArray, ne, sql } from "drizzle-orm";
import { appUser, branch, followUpTask, guardian, lead, referral, student, studentGuardian, voucher, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { authorize, can, ForbiddenError, listFilter, type PermissionContext } from "@/lib/permissions/map";
import { normalizeVnPhone } from "@/lib/phone";
import { matchPhone } from "@/features/students/service";
import { changeGuardianSchema, escapeLike, listReferralsSchema, recordReferralSchema, removeReferralSchema, searchReferrersSchema } from "./form";
import { REFERRAL_PAGE_SIZE, type LeadReferral, type ReferralItem, type ReferralListScreen, type ReferrerOption } from "./types";

export type ReferralDeps = { tx: Tx; request?: AuditRequest };

type PgError = { code?: string; constraint_name?: string; constraint?: string };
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

/** The database's refusals of a referral, as answers. Throws ForbiddenError for row security (42501). */
export function mapReferralError(err: unknown, ctx: PermissionContext): Result<never> | null {
  const c = pgError(err);
  const constraint = c.constraint_name ?? c.constraint;
  if (c.code === "42501") throw new ForbiddenError({ ctx, action: "write", resource: "referrals", reason: "role" });
  if (c.code === "23505" && constraint === "referral_tenant_student_key") return fail("referral.already_recorded");
  if (c.code === "23514") {
    switch (constraint) {
      case "referral_student_paid":
        return fail("referral.already_paid");
      case "referral_own_guardian":
        return fail("referral.own_guardian", { fields: { referringGuardianId: "referral.own_guardian" } });
      case "referral_rewarded_final":
        return fail("referral.rewarded_final");
      case "referral_student_branch":
        return fail("validation.invalid");
    }
  }
  if (c.code === "23503" && (constraint === "referral_lead_fk" || constraint === "referral_referring_guardian_fk")) {
    return fail("validation.invalid", { fields: { referringGuardianId: "validation.invalid" } });
  }
  return null;
}

type Row = {
  r: typeof referral.$inferSelect;
  branchName: string;
  studentName: string;
  studentCode: string;
  guardianName: string | null;
  voucherCode: string | null;
  voucherExpiresOn: string | null;
  voucherUsed: boolean | null;
  taskId: string | null;
  assigneeName: string | null;
  total: number;
};

const iso = (d: Date | string) => (d instanceof Date ? d : new Date(d)).toISOString();

function toItem(ctx: PermissionContext, row: Row): ReferralItem {
  const { r } = row;
  const recorded = r.status === "recorded";
  const writes = can(ctx, "write", "referrals", r.branchId);
  return {
    id: r.id,
    branchId: r.branchId,
    branchName: row.branchName,
    status: r.status,
    version: r.version,
    referredStudent: { id: r.studentId, fullName: row.studentName, studentCode: row.studentCode },
    referrer: { guardianId: r.referringGuardianId, fullName: row.guardianName },
    reward:
      r.status === "rewarded" && r.rewardKind
        ? {
            kind: r.rewardKind,
            valueVnd: r.rewardKind === "discount" ? r.rewardValueVnd : null,
            voucherId: r.rewardVoucherId,
            voucherCode: row.voucherCode,
            voucherExpiresOn: row.voucherExpiresOn,
            voucherUsed: row.voucherUsed,
            rewardedAt: r.rewardedAt ? iso(r.rewardedAt) : iso(r.updatedAt),
          }
        : null,
    taskId: row.taskId,
    taskAssigneeName: row.assigneeName,
    createdAt: iso(r.createdAt),
    canChangeGuardian: recorded && writes,
    canRemove: recorded && writes && (ctx.role === "owner" || ctx.role === "branch_manager"),
  };
}

/** One query, no N+1: referral, student, branch, and (left) guardian, voucher, task and its assignee. */
function selectReferrals(tx: Tx) {
  return tx
    .select({
      r: referral,
      branchName: branch.name,
      studentName: student.fullName,
      studentCode: student.studentCode,
      guardianName: guardian.fullName,
      voucherCode: voucher.code,
      voucherExpiresOn: voucher.expiresOn,
      voucherUsed: sql<boolean | null>`${voucher.usedCount} >= ${voucher.usageLimit}`,
      taskId: followUpTask.id,
      assigneeName: appUser.fullName,
      total: sql<number>`count(*) over ()::int`,
    })
    .from(referral)
    .innerJoin(student, and(eq(student.tenantId, referral.tenantId), eq(student.id, referral.studentId)))
    .innerJoin(branch, and(eq(branch.tenantId, referral.tenantId), eq(branch.id, referral.branchId)))
    .leftJoin(guardian, and(eq(guardian.tenantId, referral.tenantId), eq(guardian.id, referral.referringGuardianId)))
    .leftJoin(voucher, and(eq(voucher.tenantId, referral.tenantId), eq(voucher.id, referral.rewardVoucherId)))
    .leftJoin(followUpTask, and(eq(followUpTask.tenantId, referral.tenantId), eq(followUpTask.referralId, referral.id)))
    .leftJoin(appUser, and(eq(appUser.tenantId, followUpTask.tenantId), eq(appUser.id, followUpTask.assignedUserId)));
}

/** AC3: the referrals the caller may read, newest first, 50 a page. */
export async function listReferrals(deps: ReferralDeps, ctx: PermissionContext, raw: unknown): Promise<Result<ReferralListScreen>> {
  const { tx } = deps;
  const { branchIds } = listFilter(ctx, "read", "referrals");
  const parsed = listReferralsSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const input = parsed.data;
  const branchFilter = input.branchId?.toLowerCase();
  if (branchFilter) authorize(ctx, "read", "referrals", branchFilter);
  const page = input.page ?? 1;
  const conditions = [eq(referral.tenantId, ctx.tenantId), branchFilter ? eq(referral.branchId, branchFilter) : inArray(referral.branchId, branchIds)];
  if (input.status) conditions.push(eq(referral.status, input.status));
  const rows = await selectReferrals(tx)
    .where(and(...conditions))
    .orderBy(desc(referral.createdAt), desc(referral.id))
    .limit(REFERRAL_PAGE_SIZE)
    .offset((page - 1) * REFERRAL_PAGE_SIZE);
  let total = rows[0]?.total ?? 0;
  if (rows.length === 0 && page > 1) {
    const [c] = await tx.select({ n: sql<number>`count(*)::int` }).from(referral).where(and(...conditions));
    total = c?.n ?? 0;
  }
  const branches = await tx.select({ id: branch.id, name: branch.name }).from(branch).where(and(eq(branch.tenantId, ctx.tenantId), inArray(branch.id, branchIds))).orderBy(asc(branch.name));
  await writeAudit(tx, {
    action: "referral.list_viewed",
    entityType: "referral",
    metadata: { rows: rows.length, filtered: Boolean(branchFilter || input.status) },
    request: deps.request,
  });
  return ok({ items: rows.map((row) => toItem(ctx, row)), total, page, pageSize: REFERRAL_PAGE_SIZE, branches });
}

/** The lead's own student row under row security; null when the caller cannot read it. */
async function studentBranch(tx: Tx, studentId: string): Promise<string | null> {
  const [s] = await tx.select({ branchId: student.branchId }).from(student).where(eq(student.id, studentId));
  return s?.branchId ?? null;
}

/** Lead detail > "Người giới thiệu": the lead's referral, and whether the viewer may record one. */
export async function getLeadReferral(deps: ReferralDeps, ctx: PermissionContext, studentId: string): Promise<Result<LeadReferral>> {
  const { tx } = deps;
  authorize(ctx, "read", "referrals");
  const id = z_uuid(studentId);
  if (!id) return fail("validation.invalid");
  const branchId = await studentBranch(tx, id);
  if (!branchId) return fail("not_found");
  authorize(ctx, "read", "referrals", branchId);
  const [row] = await selectReferrals(tx).where(and(eq(referral.tenantId, ctx.tenantId), eq(referral.studentId, id)));
  const [isLead] = await tx.select({ id: lead.studentId }).from(lead).where(eq(lead.studentId, id));
  const paid = await studentHasPaid(tx, id);
  return ok({
    referral: row ? toItem(ctx, row) : null,
    canRecord: !row && Boolean(isLead) && !paid && can(ctx, "write", "referrals", branchId),
    studentHasPaid: paid,
  });
}

/** A payment of any enrolment of the student that is not voided (what referral_guard counts). */
async function studentHasPaid(tx: Tx, studentId: string): Promise<boolean> {
  const rows = (await tx.execute(sql`
    select 1 from payment p join enrolment e on e.tenant_id = p.tenant_id and e.id = p.enrolment_id
     where e.student_id = ${studentId}::uuid and p.voided_at is null limit 1`)) as unknown as unknown[];
  return rows.length > 0;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function z_uuid(v: unknown): string | null {
  return typeof v === "string" && UUID.test(v) ? v.toLowerCase() : null;
}

const MAX_OPTIONS = 20;

/** Families a staff member can name as the referrer: by an exact phone (any branch) or by name (own branches). */
export async function searchReferrers(deps: ReferralDeps, ctx: PermissionContext, raw: unknown): Promise<Result<ReferrerOption[]>> {
  const { tx } = deps;
  authorize(ctx, "write", "referrals");
  const parsed = searchReferrersSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: { query: "validation.invalid" } });
  const studentId = parsed.data.studentId.toLowerCase();
  const branchId = await studentBranch(tx, studentId);
  if (!branchId) return fail("not_found");
  authorize(ctx, "write", "referrals", branchId);
  const own = new Set(
    (await tx.select({ id: studentGuardian.guardianId }).from(studentGuardian).where(eq(studentGuardian.studentId, studentId))).map((g) => g.id),
  );
  const phone = normalizeVnPhone(parsed.data.query);
  if (phone && /^0[0-9]{9}$/.test(phone)) {
    const [g] = (await tx.execute(sql`select id, full_name from app_find_guardian_by_phone(${phone})`)) as unknown as { id: string; full_name: string }[];
    if (!g || own.has(g.id)) {
      await auditLookup(deps, { matched: false, matchCount: 0, hiddenCount: 0 });
      return ok([]);
    }
    const visible = new Set(ctx.branchIds);
    const matches = (await matchPhone(tx, phone)).filter((m) => m.studentCode);
    await auditLookup(deps, { matched: true, matchCount: matches.length, hiddenCount: matches.filter((m) => !(m.studentBranchId && visible.has(m.studentBranchId))).length });
    return ok([
      {
        guardianId: g.id,
        fullName: g.full_name,
        children: matches.map((m) => ({ fullName: m.studentBranchId && visible.has(m.studentBranchId) ? m.studentFullName : null, studentCode: m.studentCode as string })),
      },
    ]);
  }
  const found = await tx
    .select({ id: guardian.id, fullName: guardian.fullName })
    .from(guardian)
    .where(and(eq(guardian.tenantId, ctx.tenantId), ilike(guardian.fullName, `%${escapeLike(parsed.data.query)}%`)))
    .orderBy(asc(guardian.fullName), asc(guardian.id))
    .limit(MAX_OPTIONS + own.size);
  const options = found.filter((g) => !own.has(g.id)).slice(0, MAX_OPTIONS);
  if (options.length === 0) return ok([]);
  const kids = await tx
    .select({ guardianId: studentGuardian.guardianId, fullName: student.fullName, studentCode: student.studentCode })
    .from(studentGuardian)
    .innerJoin(student, and(eq(student.tenantId, studentGuardian.tenantId), eq(student.id, studentGuardian.studentId)))
    .where(and(eq(studentGuardian.tenantId, ctx.tenantId), inArray(studentGuardian.guardianId, options.map((o) => o.id)), ne(studentGuardian.studentId, studentId)))
    .orderBy(asc(student.studentCode));
  return ok(
    options.map((o) => ({
      guardianId: o.id,
      fullName: o.fullName,
      children: kids.filter((k) => k.guardianId === o.id).map((k) => ({ fullName: k.fullName, studentCode: k.studentCode })),
    })),
  );
}

/** One entry per lookup by phone (ADR 0007 step 5): counts only, never the phone. */
function auditLookup(deps: ReferralDeps, metadata: { matched: boolean; matchCount: number; hiddenCount: number }) {
  return writeAudit(deps.tx, { action: "student.parent_looked_up", entityType: "tenant", metadata, request: deps.request });
}

/** AC1: sales (and the owner, branch managers) record which guardian referred a lead. */
export async function recordReferral(deps: ReferralDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  const { tx } = deps;
  authorize(ctx, "write", "referrals");
  const parsed = recordReferralSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const studentId = parsed.data.studentId.toLowerCase();
  const guardianId = parsed.data.referringGuardianId.toLowerCase();
  const branchId = await studentBranch(tx, studentId);
  if (!branchId) return fail("not_found");
  authorize(ctx, "write", "referrals", branchId);
  try {
    return await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(referral)
        .values({ tenantId: ctx.tenantId, branchId, studentId, referringGuardianId: guardianId })
        .returning({ id: referral.id });
      await writeAudit(sp, { action: "referral.recorded", entityType: "referral", entityId: row.id, branchId, metadata: { studentId, referringGuardianId: guardianId }, request: deps.request });
      return ok({ id: row.id });
    });
  } catch (err) {
    const mapped = mapReferralError(err, ctx);
    if (mapped) return mapped;
    throw err;
  }
}

/** Corrects the referring guardian while the referral is only recorded. */
export async function changeReferringGuardian(deps: ReferralDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string; version: number }>> {
  const { tx } = deps;
  authorize(ctx, "write", "referrals");
  const parsed = changeGuardianSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const id = parsed.data.referralId.toLowerCase();
  const guardianId = parsed.data.referringGuardianId.toLowerCase();
  const [row] = await tx.select().from(referral).where(eq(referral.id, id));
  if (!row) return fail("not_found");
  authorize(ctx, "write", "referrals", row.branchId);
  if (row.status === "rewarded") return fail("referral.rewarded_final");
  if (row.version !== parsed.data.version) return fail("conflict.stale");
  try {
    return await tx.transaction(async (sp) => {
      const [saved] = await sp
        .update(referral)
        .set({ referringGuardianId: guardianId, version: sql`${referral.version} + 1` })
        .where(and(eq(referral.id, id), eq(referral.version, row.version)))
        .returning({ version: referral.version });
      if (!saved) throw new Abort(fail("conflict.stale"));
      await writeAudit(sp, {
        action: "referral.guardian_changed",
        entityType: "referral",
        entityId: id,
        branchId: row.branchId,
        metadata: { studentId: row.studentId, previousGuardianId: row.referringGuardianId, referringGuardianId: guardianId, version: saved.version },
        request: deps.request,
      });
      return ok({ id, version: saved.version });
    });
  } catch (err) {
    if (err instanceof Abort) return err.result;
    const mapped = mapReferralError(err, ctx);
    if (mapped) return mapped;
    throw err;
  }
}

/** The owner or a branch manager removes a referral recorded by mistake (not yet rewarded). */
export async function removeReferral(deps: ReferralDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  const { tx } = deps;
  authorize(ctx, "write", "referrals");
  // Sales record and correct; removing is the owner's and the branch manager's (referral_delete).
  if (ctx.role !== "owner" && ctx.role !== "branch_manager") throw new ForbiddenError({ ctx, action: "write", resource: "referrals", reason: "role" });
  const parsed = removeReferralSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const id = parsed.data.referralId.toLowerCase();
  const [row] = await tx.select().from(referral).where(eq(referral.id, id));
  if (!row) return fail("not_found");
  authorize(ctx, "write", "referrals", row.branchId);
  if (row.status === "rewarded") return fail("referral.rewarded_final");
  if (row.version !== parsed.data.version) return fail("conflict.stale");
  try {
    return await tx.transaction(async (sp) => {
      const [gone] = await sp.delete(referral).where(and(eq(referral.id, id), eq(referral.version, row.version), eq(referral.status, "recorded"))).returning({ id: referral.id });
      if (!gone) throw new Abort(fail("conflict.stale"));
      await writeAudit(sp, { action: "referral.removed", entityType: "referral", entityId: id, branchId: row.branchId, metadata: { studentId: row.studentId, referringGuardianId: row.referringGuardianId }, request: deps.request });
      return ok({ id });
    });
  } catch (err) {
    if (err instanceof Abort) return err.result;
    const mapped = mapReferralError(err, ctx);
    if (mapped) return mapped;
    throw err;
  }
}

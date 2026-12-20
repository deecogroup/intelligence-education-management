import "server-only";
import { inArray, sql, type SQL } from "drizzle-orm";
import { branch, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { authorize } from "@/lib/permissions/map";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { writeXlsx } from "@/lib/xlsx/write";
import { monthBounds, monthsBetween } from "@/features/finance-reports/cash-params";
import { buildPromotionModel, type DiscountGroup, type DiscountType, type PromotionModel, type PromotionUse, type ReferralGroup, type ReferralStep } from "./model";
import { promotionFileName, promotionSheets, type PromotionExportLabels } from "./export";
import type { ExportReport } from "./params";

// Discount, referral and promotion usage (issue #166). Reads `enrolment_discount` (with `promotion` and `voucher` for
// names), `referral` and `enrolment` directly as the caller: row security lets the owner, branch managers and
// accountants of the branch through (the tuition family), everyone else gets no rows; authorize(read, finance_reports)
// comes first so a refusal is a 403, never an empty report. Read-only. The discount rule is defaults row 282 (the
// lines of the enrolment's current price revision, counted in the month they were saved), widened by type.

export const PROMOTION_DETAIL_PAGE_MAX = 200;
export const PROMOTION_EXPORT_DETAIL_MAX = 5000;

type Q = { branchIds: string[]; from: string; to: string };
export type PromotionFilters = { type: DiscountType | null; promotionId: string | null; ref: ReferralStep | null };
const NO_FILTERS: PromotionFilters = { type: null, promotionId: null, ref: null };

type StudentRef = { studentId: string | null; studentCode: string; studentName: string };
export type DiscountDetail = StudentRef & { id: string; branchId: string; branchName: string; courseName: string; type: DiscountType; sourceName: string | null; amountVnd: number; savedOn: string };
export type ReferralDetail = StudentRef & { id: string; branchId: string; branchName: string; recordedOn: string; enrolled: boolean; rewarded: boolean; rewardKind: "discount" | "gift" | null; rewardValueVnd: number | null };

export type PromotionReport = PromotionModel & {
  from: string;
  to: string;
  zone: string;
  branchIds: string[];
  filters: PromotionFilters;
  /** One row per promotion with lines in the range, unordered; the screen ranks them. Charts and tables, exported too. */
  promotions: PromotionUse[];
  details: { discounts: DiscountDetail[]; referrals: ReferralDetail[]; truncated: { discounts: boolean; referrals: boolean } };
};

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

async function scopeOf(tx: Tx, ctx: StaffContext, q: Q) {
  // The role first, so an empty branch list never turns a refusal into an empty report.
  authorize(ctx, "read", "finance_reports");
  for (const id of q.branchIds) authorize(ctx, "read", "finance_reports", id);
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const { startDate, endExclusiveDate } = monthBounds(q.from, q.to);
  const branchRows = q.branchIds.length ? await tx.select({ id: branch.id, name: branch.name }).from(branch).where(inArray(branch.id, q.branchIds)) : [];
  const branches = branchRows.sort((a, b) => a.name.localeCompare(b.name, "vi") || (a.id < b.id ? -1 : 1));
  const ids = uuidArray(branches.map((b) => b.id));
  // Month edges are midnights of the tenant's calendar, as the cash report's.
  const lo = sql`(${startDate}::date)::timestamp at time zone ${zone}::text`;
  const hi = sql`(${endExclusiveDate}::date)::timestamp at time zone ${zone}::text`;
  const run = async <T>(query: SQL) => (await tx.execute(query)) as unknown as T[];
  return { zone, branches, ids, tenantId: ctx.tenantId, lo, hi, run };
}
type Scope = Awaited<ReturnType<typeof scopeOf>>;

/** The type of a discount line, as SQL (`d` = enrolment_discount, `p` = promotion): the same rule as `classifyDiscount`. */
const TYPE_SQL = sql`(case when d.discount_request_id is not null then 'manual' when d.voucher_id is not null then 'voucher' when p.kind in ('sibling', 'early_renewal') then p.kind else 'promotion' end)`;
/** Only the enrolment's current price revision counts (defaults row 282). */
const CURRENT_REVISION = sql`d.price_revision = (select max(x.revision) from enrolment_price x where x.tenant_id = d.tenant_id and x.enrolment_id = d.enrolment_id)`;

/** The referred student has an enrolment that is not cancelled (any branch the caller may read). */
const ENROLLED = sql`exists (select 1 from enrolment e where e.tenant_id = r.tenant_id and e.student_id = r.student_id and e.status <> 'cancelled')`;

/** The grouped aggregates behind the rows and totals: one round of queries for any range. */
async function promotionModel(q: Q, sc: Scope): Promise<PromotionModel> {
  const { zone, branches, ids, tenantId, lo, hi, run } = sc;
  const months = monthsBetween(q.from, q.to);
  if (branches.length === 0) return buildPromotionModel({ months, branches, discounts: [], referrals: [] });
  const [discounts, referrals] = await Promise.all([
    run<{ branch_id: string; month: string; type: DiscountType; n: number; amt: string }>(
      sql`select d.branch_id, to_char(d.created_at at time zone ${zone}::text, 'YYYY-MM') as month, ${TYPE_SQL} as type, count(*)::int as n, coalesce(sum(d.amount_vnd), 0)::text as amt
            from enrolment_discount d
            left join promotion p on p.tenant_id = d.tenant_id and p.id = d.promotion_id
           where d.tenant_id = ${tenantId}::uuid and d.branch_id = any(${ids}) and d.created_at >= ${lo} and d.created_at < ${hi} and ${CURRENT_REVISION}
           group by 1, 2, 3`,
    ),
    run<{ branch_id: string; month: string; recorded: number; enrolled: number; rewarded: number; reward_value: string }>(
      sql`select r.branch_id, to_char(r.created_at at time zone ${zone}::text, 'YYYY-MM') as month, count(*)::int as recorded,
                 (count(*) filter (where ${ENROLLED}))::int as enrolled,
                 (count(*) filter (where r.status = 'rewarded'))::int as rewarded,
                 coalesce(sum(r.reward_value_vnd) filter (where r.status = 'rewarded'), 0)::text as reward_value
            from referral r
           where r.tenant_id = ${tenantId}::uuid and r.branch_id = any(${ids}) and r.created_at >= ${lo} and r.created_at < ${hi}
           group by 1, 2`,
    ),
  ]);
  return buildPromotionModel({
    months,
    branches,
    discounts: discounts.map((r): DiscountGroup => ({ branchId: r.branch_id, month: r.month, type: r.type, count: r.n, amountVnd: Number(r.amt) })),
    referrals: referrals.map((r): ReferralGroup => ({ branchId: r.branch_id, month: r.month, recorded: r.recorded, enrolled: r.enrolled, rewarded: r.rewarded, rewardValueVnd: Number(r.reward_value) })),
  });
}

/** Aggregates only, for the change against the previous period: the same checks and the same model as the report. */
export async function getPromotionTotals(tx: Tx, ctx: StaffContext, q: Q): Promise<{ from: string; to: string; total: PromotionModel["total"] }> {
  const model = await promotionModel(q, await scopeOf(tx, ctx, q));
  return { from: q.from, to: q.to, total: model.total };
}

type Who = { student_id: string | null; student_code: string; student_name: string };

export async function getPromotionReport(tx: Tx, ctx: StaffContext, q: Q, filters: PromotionFilters = NO_FILTERS, detailMax: number = PROMOTION_DETAIL_PAGE_MAX): Promise<PromotionReport> {
  const sc = await scopeOf(tx, ctx, q);
  const { zone, branches, ids, tenantId, lo, hi, run } = sc;
  const model = await promotionModel(q, sc);
  const empty = { ...model, ...q, zone, branchIds: q.branchIds, filters, promotions: [], details: { discounts: [], referrals: [], truncated: { discounts: false, referrals: false } } };
  if (branches.length === 0) return empty;
  const name = new Map(branches.map((b) => [b.id, b.name]));
  const typeFilter = filters.type ? sql`and ${TYPE_SQL} = ${filters.type}` : sql``;
  const promoFilter = filters.promotionId ? sql`and d.promotion_id = ${filters.promotionId}::uuid` : sql``;
  const refFilter = filters.ref === "enrolled" ? sql`and ${ENROLLED}` : filters.ref === "rewarded" ? sql`and r.status = 'rewarded'` : sql``;

  const [uses, dDiscounts, dReferrals] = await Promise.all([
    run<{ promotion_id: string; name: string | null; kind: string | null; n: number; amt: string }>(
      sql`select d.promotion_id, p.name, p.kind, count(*)::int as n, coalesce(sum(d.amount_vnd), 0)::text as amt
            from enrolment_discount d
            left join promotion p on p.tenant_id = d.tenant_id and p.id = d.promotion_id
           where d.tenant_id = ${tenantId}::uuid and d.branch_id = any(${ids}) and d.promotion_id is not null and d.discount_request_id is null
             and d.created_at >= ${lo} and d.created_at < ${hi} and ${CURRENT_REVISION}
           group by 1, 2, 3`,
    ),
    // Whose discount: the student's own row when visible, else the copy kept at the branch the student left (student_former_branch).
    run<{ id: string; branch_id: string; type: DiscountType; source_name: string | null; amount_vnd: string; saved_on: string; course_name: string } & Who>(
      sql`select d.id, d.branch_id, ${TYPE_SQL} as type, coalesce(p.name, v.code) as source_name, d.amount_vnd, to_char(d.created_at at time zone ${zone}::text, 'YYYY-MM-DD') as saved_on,
                 c.name as course_name, e.student_id as student_id, coalesce(s.student_code, f.student_code, '') as student_code, coalesce(s.full_name, f.full_name, '') as student_name
            from enrolment_discount d
            join enrolment e on e.tenant_id = d.tenant_id and e.id = d.enrolment_id
            join course c on c.tenant_id = e.tenant_id and c.id = e.course_id
            left join promotion p on p.tenant_id = d.tenant_id and p.id = d.promotion_id
            left join voucher v on v.tenant_id = d.tenant_id and v.id = d.voucher_id
            left join student s on s.tenant_id = e.tenant_id and s.id = e.student_id
            left join student_former_branch f on f.tenant_id = d.tenant_id and f.branch_id = d.branch_id and f.student_id = e.student_id
           where d.tenant_id = ${tenantId}::uuid and d.branch_id = any(${ids}) and d.created_at >= ${lo} and d.created_at < ${hi} and ${CURRENT_REVISION}
             ${typeFilter} ${promoFilter}
           order by d.created_at desc, d.id limit ${detailMax + 1}`,
    ),
    run<{ id: string; branch_id: string; recorded_on: string; enrolled: boolean; rewarded: boolean; reward_kind: "discount" | "gift" | null; reward_value: string | null } & Who>(
      sql`select r.id, r.branch_id, to_char(r.created_at at time zone ${zone}::text, 'YYYY-MM-DD') as recorded_on, (${ENROLLED}) as enrolled, (r.status = 'rewarded') as rewarded,
                 r.reward_kind, r.reward_value_vnd::text as reward_value, r.student_id as student_id, coalesce(s.student_code, f.student_code, '') as student_code, coalesce(s.full_name, f.full_name, '') as student_name
            from referral r
            left join student s on s.tenant_id = r.tenant_id and s.id = r.student_id
            left join student_former_branch f on f.tenant_id = r.tenant_id and f.branch_id = r.branch_id and f.student_id = r.student_id
           where r.tenant_id = ${tenantId}::uuid and r.branch_id = any(${ids}) and r.created_at >= ${lo} and r.created_at < ${hi} ${refFilter}
           order by r.created_at desc, r.id limit ${detailMax + 1}`,
    ),
  ]);
  const who = (r: Who): StudentRef => ({ studentId: r.student_id, studentCode: r.student_code, studentName: r.student_name });
  // A promotion filter hides referral rows (a promotion has no referrals), a referral filter hides discount rows: the page shows only the list the filter is about.
  return {
    ...model,
    ...q,
    zone,
    branchIds: q.branchIds,
    filters,
    promotions: uses.map((r): PromotionUse => ({ promotionId: r.promotion_id, name: r.name, kind: r.kind === "sibling" || r.kind === "early_renewal" ? r.kind : "promotion", timesUsed: r.n, amountVnd: Number(r.amt) })),
    details: {
      discounts: dDiscounts.slice(0, detailMax).map((r) => ({ id: r.id, branchId: r.branch_id, branchName: name.get(r.branch_id) ?? "", courseName: r.course_name, type: r.type, sourceName: r.source_name, amountVnd: Number(r.amount_vnd), savedOn: r.saved_on, ...who(r) })),
      referrals: dReferrals.slice(0, detailMax).map((r) => ({ id: r.id, branchId: r.branch_id, branchName: name.get(r.branch_id) ?? "", recordedOn: r.recorded_on, enrolled: r.enrolled, rewarded: r.rewarded, rewardKind: r.reward_kind, rewardValueVnd: r.reward_value === null ? null : Number(r.reward_value), ...who(r) })),
      truncated: { discounts: dDiscounts.length > detailMax, referrals: dReferrals.length > detailMax },
    },
  };
}

/**
 * One `finance_report.exported` entry per exported branch (entity = the branch, `branch_id` set) with
 * `report: promotion_usage`, the first month (`month`) and the last (`toMonth`), and `part` (the sheet asked for,
 * or `all`). Never amounts or names.
 */
export async function recordPromotionExport(tx: Tx, report: PromotionReport, part: ExportReport | null, request?: AuditRequest): Promise<void> {
  const branchIds = [...new Set(report.branchIds)];
  for (const branchId of branchIds) {
    await writeAudit(tx, {
      action: "finance_report.exported",
      entityType: "branch",
      entityId: branchId,
      branchId,
      metadata: {
        report: "promotion_usage",
        part: part ?? "all",
        month: report.from,
        toMonth: report.to,
        rows: report.rows.filter((r) => r.branchId === branchId).length,
        truncated: report.details.truncated.discounts || report.details.truncated.referrals,
        branchCount: branchIds.length,
      },
      request,
    });
  }
}

export type PromotionFile = { bytes: Uint8Array; fileName: string };

/** Builds the Excel file (the whole report, or one of its three sheets sets) and writes the audit entries in the same transaction: no file without its entry. */
export async function buildPromotionFile(tx: Tx, ctx: StaffContext, q: Q, part: ExportReport | null, labels: PromotionExportLabels, request?: AuditRequest, now: Date = new Date()): Promise<PromotionFile> {
  // The export is the whole period: the page's drill-down filters never narrow a file.
  const report = await getPromotionReport(tx, ctx, q, NO_FILTERS, PROMOTION_EXPORT_DETAIL_MAX);
  await recordPromotionExport(tx, report, part, request);
  const today = todayIn(report.zone, now);
  return { bytes: writeXlsx(promotionSheets(report, labels, part)), fileName: promotionFileName(q.from, q.to, today, part) };
}

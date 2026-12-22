import "server-only";
import { inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { branch, type Tx } from "@/db";
import { auditPageView, type PageViewRequest } from "@/lib/audit/view";
import type { StaffContext } from "@/lib/auth/session";
import { authorize, can, ForbiddenError } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings/read";
import { monthBounds } from "./cash-params";
import { PayCommissionFilterError } from "./pay-commission-service";
import {
  buildCommissionPeoplePanel,
  buildPayPeoplePanel,
  PEOPLE_PANEL_LIMIT,
  type CommissionPersonDbRow,
  type PayCommissionPeople,
  type PayPersonDbRow,
} from "./pay-commission-people-model";

// Pay and commission per person (issue #414, migration 0157; roles.md "Pay and commission report";
// defaults rows 400, 401). app_pay_report_people / app_commission_report_people group by person and
// month as the caller and refuse the same roles as the month functions (pay_report_role,
// commission_report_role) plus the readers the center's settings leave out (*_people_role); row
// security scopes the branches. Who sees a panel: the owner always; a branch manager, accountant
// or HR (pay) / a branch manager or accountant (commission) while their role is in
// `pay.report_people_roles` / `commission.report_people_roles` (default: all of them). HR never
// sees commission; sales and teachers never reach the report (403 before anything).

type Q = { branchIds: string[]; from: string; to: string };

export type PayCommissionPeopleResult = PayCommissionPeople & {
  from: string;
  to: string;
  /** The branches read (visible ones of the request, sorted); the audit entries are per branch. Branch ids, never people's. */
  branchIds: string[];
};

const querySchema = z.object({
  branchIds: z.array(z.uuid()).max(1000),
  from: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  to: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
});

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

type PgError = { code?: string; constraint?: string };
const pgError = (e: unknown): PgError => {
  const err = e as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
  const c = err.cause ?? err;
  return { code: c.code, constraint: c.constraint_name };
};

/**
 * Whether the caller sees each section per person: the section itself (permission map) and, for a
 * role other than the owner, the center's setting. The database checks the same again; this
 * decides whether the page asks at all, so a role the setting leaves out gets no panel, not a 403.
 */
export async function payCommissionPeopleAccess(tx: Tx, ctx: StaffContext): Promise<{ pay: boolean; commission: boolean }> {
  const pay = can(ctx, "read", "pay_report");
  const commission = can(ctx, "read", "commission_report");
  if (ctx.role === "owner") return { pay, commission };
  if (!pay && !commission) return { pay: false, commission: false };
  const s = await getTenantSettings(tx, ["pay.report_people_roles", "commission.report_people_roles"]);
  const payRoles: readonly string[] = s["pay.report_people_roles"];
  const commissionRoles: readonly string[] = s["commission.report_people_roles"];
  return { pay: pay && payRoles.includes(ctx.role), commission: commission && commissionRoles.includes(ctx.role) };
}

/**
 * The per-person panels for the report's filter (the same `{ branchIds, from, to }` as
 * getPayCommissionReport). Refuses like the report first (403 before any read); a section the
 * caller may not see per person is null and its function is not called.
 */
export async function getPayCommissionPeople(tx: Tx, ctx: StaffContext, q: Q, limit: number = PEOPLE_PANEL_LIMIT): Promise<PayCommissionPeopleResult> {
  authorize(ctx, "read", "pay_report");
  for (const id of q.branchIds) authorize(ctx, "read", "pay_report", id);
  const parsed = querySchema.safeParse(q);
  if (!parsed.success) throw new PayCommissionFilterError();
  const access = await payCommissionPeopleAccess(tx, ctx);
  const branchRows = q.branchIds.length ? await tx.select({ id: branch.id }).from(branch).where(inArray(branch.id, q.branchIds)) : [];
  const ids = branchRows.map((b) => b.id).sort();
  const empty = { from: q.from, to: q.to, branchIds: ids };
  if (ids.length === 0) {
    return { ...empty, pay: access.pay ? buildPayPeoplePanel([], limit) : null, commission: access.commission ? buildCommissionPeoplePanel([], limit) : null };
  }
  const { startDate } = monthBounds(q.from, q.to);
  const toDate = `${q.to}-01`;
  const arr = uuidArray(ids);
  const run = async <T>(query: SQL) => (await tx.execute(query)) as unknown as T[];

  /** null = the database says this role does not see the section per person (the setting changed in between). */
  const read = async <T>(resource: "pay_report" | "commission_report", query: SQL): Promise<T[] | null> => {
    try {
      return await run<T>(query);
    } catch (e) {
      const { code, constraint } = pgError(e);
      if (code === "42501" && (constraint === "pay_report_people_role" || constraint === "commission_report_people_role")) return null;
      if (code === "42501") throw new ForbiddenError({ ctx, action: "read", resource, branchId: null, reason: "role" });
      if (code === "22023") throw new PayCommissionFilterError();
      throw e;
    }
  };

  let pay: PayCommissionPeople["pay"] = null;
  if (access.pay) {
    type Raw = { person_id: string; name: string | null; month: string; approved_vnd: string; approved_statement_count: number; draft_vnd: string; draft_statement_count: number; unpriced_line_count: number };
    const rows = await read<Raw>(
      "pay_report",
      sql`select teacher_id as person_id, teacher_name as name, to_char(month, 'YYYY-MM') as month, approved_vnd::text as approved_vnd,
                 approved_statement_count, draft_vnd::text as draft_vnd, draft_statement_count, unpriced_line_count
            from app_pay_report_people(${arr}, ${startDate}::date, ${toDate}::date)`,
    );
    if (rows) {
      const dbRows: PayPersonDbRow[] = rows.map((r) => ({
        personId: r.person_id,
        name: r.name,
        month: r.month,
        approvedVnd: Number(r.approved_vnd),
        approvedStatementCount: r.approved_statement_count,
        draftVnd: Number(r.draft_vnd),
        draftStatementCount: r.draft_statement_count,
        unpricedLineCount: r.unpriced_line_count,
      }));
      pay = buildPayPeoplePanel(dbRows, limit);
    }
  }

  let commission: PayCommissionPeople["commission"] = null;
  if (access.commission) {
    type Raw = { person_id: string; name: string | null; month: string; approved_vnd: string; approved_statement_count: number; draft_vnd: string; draft_statement_count: number; unfiled_vnd: string; unfiled_line_count: number };
    const rows = await read<Raw>(
      "commission_report",
      sql`select sales_user_id as person_id, sales_name as name, to_char(month, 'YYYY-MM') as month, approved_vnd::text as approved_vnd,
                 approved_statement_count, draft_vnd::text as draft_vnd, draft_statement_count, unfiled_vnd::text as unfiled_vnd, unfiled_line_count
            from app_commission_report_people(${arr}, ${startDate}::date, ${toDate}::date)`,
    );
    if (rows) {
      const dbRows: CommissionPersonDbRow[] = rows.map((r) => ({
        personId: r.person_id,
        name: r.name,
        month: r.month,
        approvedVnd: Number(r.approved_vnd),
        approvedStatementCount: r.approved_statement_count,
        draftVnd: Number(r.draft_vnd),
        draftStatementCount: r.draft_statement_count,
        unfiledVnd: Number(r.unfiled_vnd),
        unfiledLineCount: r.unfiled_line_count,
      }));
      commission = buildCommissionPeoplePanel(dbRows, limit);
    }
  }
  return { ...empty, pay, commission };
}

/**
 * The view audit (defaults row 401): one `pay_report.people_viewed` per branch read when the pay
 * panel is shown, and one `commission_report.people_viewed` per branch when the commission panel
 * is (entity = the branch, `branch_id` set, so each entry is read by that branch's readers of the
 * section, never by HR for commission). Metadata: month range, people ranked, branch count; never
 * amounts, names or people's ids. Call it in the page's transaction after getPayCommissionPeople,
 * with the `beginPageView()` result, so a prefetch render or a Server Action refresh writes nothing
 * extra (issue #314).
 */
export async function recordPayCommissionPeopleView(tx: Tx, people: PayCommissionPeopleResult, view?: PageViewRequest): Promise<void> {
  const sections = [
    { action: "pay_report.people_viewed" as const, panel: people.pay },
    { action: "commission_report.people_viewed" as const, panel: people.commission },
  ];
  for (const { action, panel } of sections) {
    if (!panel) continue;
    for (const branchId of people.branchIds) {
      await auditPageView(tx, view, {
        action,
        entityType: "branch",
        entityId: branchId,
        branchId,
        metadata: { month: people.from, toMonth: people.to, rows: panel.personCount, branchCount: people.branchIds.length },
      });
    }
  }
}

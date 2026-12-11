// The platform operator's view of active-student usage (issue #182, architecture.md §4): until the
// platform admin exists (#185) there is no cross-tenant read, so each active center is read as its
// own `system` actor, one transaction per center, and the rows are put together here. Used by
// scripts/usage.mts only (the one place besides src/jobs/ that may import @/db/platform). Same
// figures as the owner sees: the center's total is the sum of its branches. No "server-only"
// marker: it runs under tsx.
import { sql } from "drizzle-orm";
import { TenantNotActiveError, withSystemActor } from "@/db";
import { listActiveTenantIds } from "@/db/platform";
import { addMonths } from "@/features/finance-reports/cash-params";
import { tenantUsageMonth } from "./recalculate";

export type PlatformUsageRow = { tenantId: string; subdomain: string; branchCode: string; month: string; count: number; centerTotal: number };

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

/** The `months` months up to the center's current month, oldest first, with each branch's count (a month without a row counts 0). */
export async function listTenantUsage(tenantId: string, months: number, deps: { db?: Db } = {}): Promise<PlatformUsageRow[]> {
  try {
    return await withSystemActor(
      tenantId,
      async (tx) => {
        const current = await tenantUsageMonth(tx, 0);
        const list = Array.from({ length: months }, (_, i) => addMonths(current, i - (months - 1)));
        const [sub] = (await tx.execute(sql`select app_tenant_subdomain() as subdomain`)) as unknown as { subdomain: string | null }[];
        const subdomain = sub?.subdomain ?? "";
        const branches = (await tx.execute(sql`select id, code from branch order by code, id`)) as unknown as { id: string; code: string }[];
        const stored = (await tx.execute(
          sql`select branch_id, to_char(month, 'YYYY-MM') as month, student_count from active_student_count
               where month >= ${`${list[0]}-01`}::date and month <= ${`${current}-01`}::date`,
        )) as unknown as { branch_id: string; month: string; student_count: number }[];
        const counts = new Map(stored.map((r) => [`${r.month}|${r.branch_id}`, r.student_count]));
        return list.flatMap((month) => {
          const perBranch = branches.map((b) => ({ code: b.code, count: counts.get(`${month}|${b.id}`) ?? 0 }));
          const centerTotal = perBranch.reduce((n, b) => n + b.count, 0);
          return perBranch.map((b) => ({ tenantId, subdomain, branchCode: b.code, month, count: b.count, centerTotal }));
        });
      },
      deps.db,
    );
  } catch (e) {
    // A suspended or closed center is skipped (architecture.md §5 open item).
    if (e instanceof TenantNotActiveError) return [];
    throw e;
  }
}

/** Every active center, in turn, as that center's system actor. */
export async function listPlatformUsage(months: number, deps: { tenantIds?: string[]; db?: Db } = {}): Promise<PlatformUsageRow[]> {
  const ids = deps.tenantIds ?? (await listActiveTenantIds());
  const out: PlatformUsageRow[] = [];
  for (const id of ids) out.push(...(await listTenantUsage(id, months, { db: deps.db })));
  return out.sort((a, b) => a.subdomain.localeCompare(b.subdomain) || a.branchCode.localeCompare(b.branchCode) || (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
}

const CSV_HEADER = ["tenant_id", "subdomain", "branch_code", "month", "active_students", "center_total"] as const;
const csvCell = (v: string | number): string => {
  const s = String(v);
  // Guard against spreadsheet formulas and quote what needs it.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** CSV for stdout: one line per center, branch and month, plus the center's total for that month. */
export function usageCsv(rows: readonly PlatformUsageRow[]): string {
  const lines = [CSV_HEADER.join(",")];
  for (const r of rows) lines.push([r.tenantId, r.subdomain, r.branchCode, r.month, r.count, r.centerTotal].map(csvCell).join(","));
  return lines.join("\n") + "\n";
}

// The active-student usage jobs (issue #182, architecture.md §4 "Migrated: active-student usage
// counts"). `usage.count` runs daily: for every active tenant, as the system actor, one
// transaction per month recalculates the previous local month, then the current one (each center's
// months come from its own time zone in SQL). `usage.recalculate` is the manual job started by
// `pnpm usage recalculate`: one given month for one center or every active center. A failing
// tenant is reported by class name only and the next one runs. A suspended center is skipped.
import { TenantNotActiveError, withSystemActor } from "@/db";
import { recalculateUsageMonth, tenantUsageMonth, USAGE_MONTH, type UsageTrigger } from "@/features/usage/recalculate";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type UsageCountTotals = { tenants: number; months: number; changedBranchRows: number };
const ZERO: UsageCountTotals = { tenants: 0, months: 0, changedBranchRows: 0 };

/** One center, the previous and the current local month, one transaction each. Not active = skipped (zero). */
export async function countUsageTenant(tenantId: string, deps: { db?: Db } = {}): Promise<UsageCountTotals> {
  const total = { ...ZERO };
  try {
    for (const offset of [-1, 0] as const) {
      const r = await withSystemActor(
        tenantId,
        async (tx) => recalculateUsageMonth(tx, await tenantUsageMonth(tx, offset), "schedule"),
        deps.db,
      );
      total.months += 1;
      total.changedBranchRows += r.changedBranchCount;
    }
    total.tenants = 1;
  } catch (e) {
    if (e instanceof TenantNotActiveError) return { ...ZERO };
    throw e;
  }
  return total;
}

/** Every tenant in turn; a failing tenant is reported (class name only) and the next one runs. */
export async function countUsageTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  countOne: (tenantId: string) => Promise<UsageCountTotals> = (id) => countUsageTenant(id),
): Promise<UsageCountTotals> {
  const total = { ...ZERO };
  for (const tenantId of tenantIds) {
    try {
      const r = await countOne(tenantId);
      total.tenants += r.tenants;
      total.months += r.months;
      total.changedBranchRows += r.changedBranchRows;
    } catch (e) {
      onError(tenantId, e instanceof Error ? e.constructor.name : typeof e);
    }
  }
  return total;
}

/** One manual recalculation of one month for one center (audited as `manual`). Not active = skipped (false). */
export async function recalculateUsageTenant(tenantId: string, month: string, trigger: UsageTrigger = "manual", deps: { db?: Db } = {}): Promise<boolean> {
  if (!USAGE_MONTH.test(month)) throw new RangeError("month must be YYYY-MM");
  try {
    await withSystemActor(tenantId, (tx) => recalculateUsageMonth(tx, month, trigger), deps.db);
    return true;
  } catch (e) {
    if (e instanceof TenantNotActiveError) return false;
    throw e;
  }
}

/** True when the error is the database refusing a month that has not started (22023): drop the job. */
export function isMonthNotStarted(e: unknown): boolean {
  const code = ((e as { cause?: { code?: string } } | null)?.cause?.code ?? (e as { code?: string } | null)?.code) as string | undefined;
  return code === "22023";
}

export type UsageRecalculateOutcome = { recalculated: number; skipped: number; refused: number; failed: number };

/**
 * The manual job: `tenantIds` is the one tenant or every active center. A month that has not started
 * is refused by the function (22023): counted as `refused`, the job is dropped (never retried).
 */
export async function recalculateUsageTenants(
  tenantIds: readonly string[],
  month: string,
  onError: (tenantId: string, errorName: string) => void,
  one: (tenantId: string, month: string) => Promise<boolean> = (id, m) => recalculateUsageTenant(id, m),
): Promise<UsageRecalculateOutcome> {
  const out: UsageRecalculateOutcome = { recalculated: 0, skipped: 0, refused: 0, failed: 0 };
  for (const tenantId of tenantIds) {
    try {
      if (await one(tenantId, month)) out.recalculated += 1;
      else out.skipped += 1;
    } catch (e) {
      if (isMonthNotStarted(e)) out.refused += 1;
      else out.failed += 1;
      onError(tenantId, e instanceof Error ? e.constructor.name : typeof e);
    }
  }
  return out;
}

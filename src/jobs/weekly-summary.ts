// The weekly owner summary job (issue #162, ADR 0023, architecture.md "Migrated: weekly owner summary"). Every five minutes,
// for every active tenant, as the system actor, in one transaction: read the center's `summary.weekly.*` settings, ask the pure
// schedule (weeklySummaryDue) whether it is due in the center's own time zone, and if so file one staff message per active
// owner for the week that has just ended (enqueueOwnerWeeklySummaries; once per owner and week by a unique key, so a repeat
// run, two workers or a changed day file nothing twice). The figures are read later, when the email is built
// (registerWeeklySummaryRenderer). One tenant's failure does not stop the next. Logs counts and the tenant id only, never a
// figure. No "server-only" marker: the message worker (run by tsx outside Next) imports this file.
import { TenantNotActiveError, withSystemActor, type Tx } from "@/db";
import { weeklySummaryDue } from "@/features/weekly-summary/schedule";
import { buildOwnerWeeklySummary, renderOwnerWeeklySummary } from "@/features/weekly-summary/service";
import { env } from "@/lib/env";
import { enqueueOwnerWeeklySummaries } from "@/lib/messaging/staff-message/enqueue";
import type { StaffJobSender } from "@/lib/messaging/staff-message/jobs";
import { registerStaffEmailRenderer } from "@/lib/messaging/staff-message/renderers";
import { getTenantSettings } from "@/lib/settings/read";
import { tenantToday } from "@/lib/tenancy/today";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type WeeklySummaryResult = { due: number; filed: number };
const ZERO: WeeklySummaryResult = { due: 0, filed: 0 };

const SETTING_KEYS = ["summary.weekly.enabled", "summary.weekly.weekday", "summary.weekly.minute"] as const;

/** FEATURE_WEEKLY_SUMMARY, readable by the worker (src/features/weekly-summary/flag.ts is server-only). */
export function weeklySummaryJobEnabled(): boolean {
  return env().FEATURE_WEEKLY_SUMMARY === "on";
}

/** `YYYY-MM-DD` moved by `days`. */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The job's body for the current center, inside a system-actor transaction (also what the DB tests run in a rolled-back one). */
export async function weeklySummaryInTx(
  tx: Tx,
  tenantId: string,
  deps: { now?: () => Date; jobs?: StaffJobSender } = {},
): Promise<WeeklySummaryResult> {
  const settings = await getTenantSettings(tx, SETTING_KEYS);
  const now = deps.now ?? (() => new Date());
  const { timeZone } = await tenantToday({ tx, now }, tenantId);
  const due = weeklySummaryDue(
    {
      enabled: settings["summary.weekly.enabled"],
      weekday: settings["summary.weekly.weekday"] as Parameters<typeof weeklySummaryDue>[0]["weekday"],
      minute: settings["summary.weekly.minute"],
    },
    now(),
    timeZone,
  );
  if (!due) return { ...ZERO };
  const filed = await enqueueOwnerWeeklySummaries(tx, { tenantId, weekStart: due.weekStart }, deps.jobs);
  return { due: 1, filed };
}

/** One tenant in one system transaction. A tenant that is not active is skipped (zeros). */
export async function weeklySummaryTenant(
  tenantId: string,
  deps: { db?: Db; now?: () => Date; jobs?: StaffJobSender } = {},
): Promise<WeeklySummaryResult> {
  try {
    return await withSystemActor(tenantId, (tx) => weeklySummaryInTx(tx, tenantId, deps), deps.db);
  } catch (e) {
    if (e instanceof TenantNotActiveError) return { ...ZERO };
    throw e;
  }
}

/** Every tenant in turn; a failing tenant is reported (class name only) and the next one runs. */
export async function weeklySummaryTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  one: (tenantId: string) => Promise<WeeklySummaryResult> = (id) => weeklySummaryTenant(id),
): Promise<WeeklySummaryResult> {
  const total: WeeklySummaryResult = { ...ZERO };
  for (const tenantId of tenantIds) {
    try {
      const r = await one(tenantId);
      total.due += r.due;
      total.filed += r.filed;
    } catch (e) {
      onError(tenantId, e instanceof Error ? e.constructor.name : typeof e);
    }
  }
  return total;
}

/**
 * The email renderer of `owner_weekly_summary` (ADR 0023 §5), run by the delivery in its `sending` transaction. Answers null
 * (the row becomes `cancelled`) when the summary is switched off (flag or the center's setting) or a newer week has ended:
 * the week of the row is then over a week old.
 */
export async function renderWeeklySummaryEmail(
  m: { id: string; tenantId: string; centerName: string; periodStart: string | null },
  tx: Tx,
  deps: { now?: () => Date } = {},
): Promise<{ subject: string; text: string } | null> {
  if (!m.periodStart) throw new Error("an owner weekly summary has no period");
  if (!weeklySummaryJobEnabled()) return null;
  const settings = await getTenantSettings(tx, ["summary.weekly.enabled"]);
  if (!settings["summary.weekly.enabled"]) return null;
  const { today } = await tenantToday({ tx, now: deps.now }, m.tenantId);
  if (addDays(m.periodStart, 14) <= today) return null;
  const summary = await buildOwnerWeeklySummary(tx, { tenantId: m.tenantId, centerName: m.centerName, weekStart: m.periodStart });
  return renderOwnerWeeklySummary(summary, "vi");
}

/** Registers the renderer at worker start (like registerStaffLinkMinters). */
export function registerWeeklySummaryRenderer(): void {
  registerStaffEmailRenderer("owner_weekly_summary", (m, tx) => renderWeeklySummaryEmail(m, tx));
}

// The daily owner alerts job (issue #161, ADR 0019, architecture.md "Migrated: owner alerts"). For every active tenant,
// as the system actor, in one transaction: read the center's alert settings, measure every branch
// (app_owner_alert_measures, one call), decide with the pure rules (evaluateOwnerAlerts) and sync the owner_alert rows
// (open once per condition, refresh, clear). Opening a row notifies (database trigger). "Today" is each center's own
// calendar day. Idempotent: a second run the same day only refreshes `last_seen_on`. One tenant's failure does not stop
// the next. Logs counts and the tenant id only, never a figure. No "server-only" marker: the message worker (run by tsx
// outside Next) imports this file.
import { TenantNotActiveError, withSystemActor, type Tx } from "@/db";
import { evaluateOwnerAlerts } from "@/features/owner-alerts/rules";
import { readOwnerAlertMeasures, readOwnerAlertSettings, syncOwnerAlerts } from "@/features/owner-alerts/service";
import { env } from "@/lib/env";
import { tenantToday } from "@/lib/tenancy/today";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type OwnerAlertsResult = { opened: number; seen: number; cleared: number };
const ZERO: OwnerAlertsResult = { opened: 0, seen: 0, cleared: 0 };

/** FEATURE_OWNER_ALERTS, readable by the worker (src/features/owner-alerts/flag.ts is server-only). */
export function ownerAlertsJobEnabled(): boolean {
  return env().FEATURE_OWNER_ALERTS === "on";
}

/** The job's body for the current center, inside a system-actor transaction (also what the DB tests run in a rolled-back one). */
export async function ownerAlertsInTx(tx: Tx, tenantId: string, now: () => Date = () => new Date()): Promise<OwnerAlertsResult> {
  const settings = await readOwnerAlertSettings(tx);
  const { today } = await tenantToday({ tx, now }, tenantId);
  const measures = await readOwnerAlertMeasures(tx, {
    today,
    classDaysAhead: settings["alerts.class_under_minimum.days_before_start"],
  });
  const verdicts = evaluateOwnerAlerts(measures, settings, { today, now: now() });
  return syncOwnerAlerts(tx, verdicts, { today, accountantAccess: settings["alerts.accountant_access"] });
}

/** Evaluates and syncs one tenant in one system transaction. A tenant that is not active is skipped (zeros). */
export async function ownerAlertsTenant(
  tenantId: string,
  deps: { db?: Db; now?: () => Date } = {},
): Promise<OwnerAlertsResult> {
  try {
    return await withSystemActor(tenantId, (tx) => ownerAlertsInTx(tx, tenantId, deps.now), deps.db);
  } catch (e) {
    if (e instanceof TenantNotActiveError) return { ...ZERO };
    throw e;
  }
}

/** Every tenant in turn; a failing tenant is reported (class name only) and the next one runs. */
export async function ownerAlertsTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  one: (tenantId: string) => Promise<OwnerAlertsResult> = (id) => ownerAlertsTenant(id),
): Promise<OwnerAlertsResult> {
  const total: OwnerAlertsResult = { ...ZERO };
  for (const tenantId of tenantIds) {
    try {
      const r = await one(tenantId);
      total.opened += r.opened;
      total.seen += r.seen;
      total.cleared += r.cleared;
    } catch (e) {
      onError(tenantId, e instanceof Error ? e.constructor.name : typeof e);
    }
  }
  return total;
}

// Owner alerts, the rules (issue #161, ADR 0019, architecture.md "Migrated: owner alerts"). Pure: no I/O. The database
// supplies measures only (app_owner_alert_measures); the thresholds are tenant settings. Integer arithmetic only: VND
// products in BigInt, percentages as cross-multiplied integers, never floats.
import type { OwnerAlertKind } from "@/db/schema";
import type { OwnerAlertMeasures, OwnerAlertSettings, OwnerAlertVerdict } from "./types";

const HOUR_MS = 3_600_000;

/** `YYYY-MM-DD` to its day of the month and the days in that month. */
export function monthPosition(today: string): { day: number; dim: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today);
  if (!m) throw new Error("owner alerts: today must be YYYY-MM-DD");
  const year = Number(m[1]);
  const month = Number(m[2]);
  return { day: Number(m[3]), dim: new Date(Date.UTC(year, month, 0)).getUTCDate() };
}

const big = (n: number) => BigInt(n);

/** Sales so far in the month are below `pace_percent` % of the target pro rata to today. */
export function behindTargetHolds(m: OwnerAlertMeasures, s: OwnerAlertSettings, today: string): boolean {
  if (m.salesTargetVnd === null || m.salesTargetVnd <= 0) return false;
  const { day, dim } = monthPosition(today);
  if (day < s["alerts.behind_target.from_day"]) return false;
  const sales = big(m.salesMonthVnd ?? 0);
  return sales * BigInt(100) * big(dim) < big(s["alerts.behind_target.pace_percent"]) * big(m.salesTargetVnd) * big(day);
}

/** Last month's renewal rate is at least `points` points below the three months before (open renewals left out). */
export function renewalsDropHolds(m: OwnerAlertMeasures, s: OwnerAlertSettings): boolean {
  const min = s["alerts.renewals_drop.min_decided"];
  const dl = (m.renewalsRenewedLast ?? 0) + (m.renewalsLostLast ?? 0);
  const db = (m.renewalsRenewedBefore ?? 0) + (m.renewalsLostBefore ?? 0);
  if (dl < min || db < min || dl === 0 || db === 0) return false;
  const lastRenewed = big(m.renewalsRenewedLast ?? 0);
  const beforeRenewed = big(m.renewalsRenewedBefore ?? 0);
  return (
    BigInt(100) * (beforeRenewed * big(dl) - lastRenewed * big(db)) >=
    big(s["alerts.renewals_drop.points"]) * big(db) * big(dl)
  );
}

export function overdueHighHolds(m: OwnerAlertMeasures, s: OwnerAlertSettings): boolean {
  return m.overdueVnd !== null && m.overdueVnd > s["alerts.overdue_high.amount_vnd"];
}

export function classUnderMinimumHolds(m: OwnerAlertMeasures): boolean {
  return m.classesUnderMinimum !== null && m.classesUnderMinimum > 0;
}

/** Last month's leavers are at least `rise_percent` % above the monthly average of the three months before, and enough. */
export function leaversSpikeHolds(m: OwnerAlertMeasures, s: OwnerAlertSettings): boolean {
  const last = m.leaversLast ?? 0;
  const before = m.leaversBefore ?? 0;
  if (last < s["alerts.leavers_spike.min_leavers"]) return false;
  return BigInt(300) * big(last) >= big(100 + s["alerts.leavers_spike.rise_percent"]) * big(before);
}

/** Something in the owner's approvals list has waited at least `wait_hours` hours. */
export function approvalsWaitingHolds(m: OwnerAlertMeasures, s: OwnerAlertSettings, now: Date): boolean {
  if (m.approvalsOldestAt === null) return false;
  const oldest = Date.parse(m.approvalsOldestAt);
  if (Number.isNaN(oldest)) return false;
  return now.getTime() - oldest >= s["alerts.approvals_waiting.wait_hours"] * HOUR_MS;
}

const verdict = (kind: OwnerAlertKind, branchId: string | null, enabled: boolean, condition: () => boolean): OwnerAlertVerdict => ({
  kind,
  branchId,
  enabled,
  holds: enabled && condition(),
});

/**
 * The verdicts of every alert: five per branch row and one for the center row. An alert whose setting is off never
 * holds (`enabled: false`, so the sync closes an open one with `turned_off`).
 */
export function evaluateOwnerAlerts(
  measures: readonly OwnerAlertMeasures[],
  s: OwnerAlertSettings,
  at: { today: string; now: Date },
): OwnerAlertVerdict[] {
  const out: OwnerAlertVerdict[] = [];
  for (const m of measures) {
    if (m.branchId === null) {
      out.push(verdict("approvals_waiting", null, s["alerts.approvals_waiting.enabled"], () => approvalsWaitingHolds(m, s, at.now)));
      continue;
    }
    out.push(
      verdict("behind_target", m.branchId, s["alerts.behind_target.enabled"], () => behindTargetHolds(m, s, at.today)),
      verdict("renewals_drop", m.branchId, s["alerts.renewals_drop.enabled"], () => renewalsDropHolds(m, s)),
      verdict("overdue_high", m.branchId, s["alerts.overdue_high.enabled"], () => overdueHighHolds(m, s)),
      verdict("class_under_minimum", m.branchId, s["alerts.class_under_minimum.enabled"], () => classUnderMinimumHolds(m)),
      verdict("leavers_spike", m.branchId, s["alerts.leavers_spike.enabled"], () => leaversSpikeHolds(m, s)),
    );
  }
  return out;
}

// Owner alerts (issue #161, ADR 0019, architecture.md "Migrated: owner alerts"). Client-safe types.
import type { OwnerAlertKind } from "@/db/schema";
import type { SettingKey, SettingValues } from "@/lib/settings/registry";

/** One row of app_owner_alert_measures (bigint columns as number, checked safe; dates ISO). Null = not measured. */
export type OwnerAlertMeasures = {
  /** The branch; null for the center row (approvals). */
  branchId: string | null;
  salesMonthVnd: number | null;
  salesTargetVnd: number | null;
  renewalsRenewedLast: number | null;
  renewalsLostLast: number | null;
  renewalsOpenLast: number | null;
  renewalsRenewedBefore: number | null;
  renewalsLostBefore: number | null;
  renewalsOpenBefore: number | null;
  overdueVnd: number | null;
  overdueCount: number | null;
  classesUnderMinimum: number | null;
  leaversLast: number | null;
  leaversBefore: number | null;
  approvalsWaiting: number | null;
  approvalsOldestAt: string | null;
};

/** The value of every `alerts.*` setting, by its registry key. */
export type OwnerAlertSettings = Pick<SettingValues, OwnerAlertSettingKey>;

export type OwnerAlertVerdict = {
  kind: OwnerAlertKind;
  /** null only for the center-level approvals alert. */
  branchId: string | null;
  enabled: boolean;
  holds: boolean;
};

export type OwnerAlertItem = {
  id: string;
  kind: OwnerAlertKind;
  branchId: string | null;
  /** null for the center-level approvals alert ("Toàn trung tâm"). */
  branchName: string | null;
  /** YYYY-MM-DD, the tenant's calendar. */
  openedOn: string;
  lastSeenOn: string;
  /** The page that shows the figure behind it. */
  href: string;
};

/** The setting keys behind each kind, for the one that turns it off and the thresholds. */
export const OWNER_ALERT_SETTING_KEYS = [
  "alerts.behind_target.enabled",
  "alerts.behind_target.from_day",
  "alerts.behind_target.pace_percent",
  "alerts.renewals_drop.enabled",
  "alerts.renewals_drop.points",
  "alerts.renewals_drop.min_decided",
  "alerts.overdue_high.enabled",
  "alerts.overdue_high.amount_vnd",
  "alerts.class_under_minimum.enabled",
  "alerts.class_under_minimum.days_before_start",
  "alerts.leavers_spike.enabled",
  "alerts.leavers_spike.rise_percent",
  "alerts.leavers_spike.min_leavers",
  "alerts.approvals_waiting.enabled",
  "alerts.approvals_waiting.wait_hours",
  "alerts.accountant_access",
] as const satisfies readonly SettingKey[];

export type OwnerAlertSettingKey = (typeof OWNER_ALERT_SETTING_KEYS)[number];

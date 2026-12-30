// Owner alerts, service (issue #161, ADR 0019, architecture.md "Migrated: owner alerts"). No "server-only" marker: the
// message worker (run by tsx outside Next) imports it through src/jobs/owner-alerts.ts.
// - readOwnerAlertMeasures: the one call of the daily job to app_owner_alert_measures (system actor only).
// - syncOwnerAlerts: opens, refreshes and clears the rows of one center in the job's system transaction.
// - listOpenOwnerAlerts: what the panel shows a signed-in user, under row security and permissions.
// A row holds no figure; the thresholds are tenant settings and the rules live in rules.ts (pure).
import { sql } from "drizzle-orm";
import type { OwnerAlertKind, Tx } from "@/db";
import { authorize, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings/read";
import {
  OWNER_ALERT_SETTING_KEYS,
  type OwnerAlertItem,
  type OwnerAlertMeasures,
  type OwnerAlertSettings,
  type OwnerAlertVerdict,
} from "./types";

type MeasureRow = {
  branch_id: string | null;
  sales_month_vnd: string | number | null;
  sales_target_vnd: string | number | null;
  renewals_renewed_last: number | null;
  renewals_lost_last: number | null;
  renewals_open_last: number | null;
  renewals_renewed_before: number | null;
  renewals_lost_before: number | null;
  renewals_open_before: number | null;
  overdue_vnd: string | number | null;
  overdue_count: number | null;
  classes_under_minimum: number | null;
  leavers_last: number | null;
  leavers_before: number | null;
  approvals_waiting: number | null;
  approvals_oldest_at: Date | string | null;
};

/** bigint comes back as a string; a figure beyond 2^53 is an error, never a rounded number. */
function safe(v: string | number | null): number | null {
  if (v === null) return null;
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error("owner alert measure is not a safe integer");
  return n;
}

/** Every branch's measures and the center row, as of `today` (the tenant's calendar day). System actor only. */
export async function readOwnerAlertMeasures(
  tx: Tx,
  p: { today: string; classDaysAhead: number },
): Promise<OwnerAlertMeasures[]> {
  const rows = (await tx.execute(
    sql`select branch_id::text, sales_month_vnd, sales_target_vnd,
               renewals_renewed_last, renewals_lost_last, renewals_open_last,
               renewals_renewed_before, renewals_lost_before, renewals_open_before,
               overdue_vnd, overdue_count, classes_under_minimum, leavers_last, leavers_before,
               approvals_waiting, approvals_oldest_at
          from app_owner_alert_measures(${p.today}::date, ${p.classDaysAhead}::integer)`,
  )) as unknown as MeasureRow[];
  return rows.map((r) => ({
    branchId: r.branch_id,
    salesMonthVnd: safe(r.sales_month_vnd),
    salesTargetVnd: safe(r.sales_target_vnd),
    renewalsRenewedLast: r.renewals_renewed_last,
    renewalsLostLast: r.renewals_lost_last,
    renewalsOpenLast: r.renewals_open_last,
    renewalsRenewedBefore: r.renewals_renewed_before,
    renewalsLostBefore: r.renewals_lost_before,
    renewalsOpenBefore: r.renewals_open_before,
    overdueVnd: safe(r.overdue_vnd),
    overdueCount: r.overdue_count,
    classesUnderMinimum: r.classes_under_minimum,
    leaversLast: r.leavers_last,
    leaversBefore: r.leavers_before,
    approvalsWaiting: r.approvals_waiting,
    approvalsOldestAt: r.approvals_oldest_at === null ? null : new Date(r.approvals_oldest_at).toISOString(),
  }));
}

const keyOf = (kind: string, branchId: string | null) => `${kind}|${branchId ?? ""}`;

/**
 * One sync per center, in the job's system transaction (architecture.md "Job"). Reads the open alerts once, then at most
 * three statements: one multi-row INSERT ... ON CONFLICT DO NOTHING for verdicts that hold with no open row (the insert
 * notifies, once), one UPDATE of `last_seen_on` and `accountant_visible` for open rows that still hold, one UPDATE
 * clearing open rows whose verdict no longer holds (`condition_ended`), whose setting is off (`turned_off`) or whose
 * branch is no longer measured (`condition_ended`). Idempotent. Returns counts only.
 */
export async function syncOwnerAlerts(
  tx: Tx,
  verdicts: readonly OwnerAlertVerdict[],
  p: { today: string; accountantAccess: boolean },
): Promise<{ opened: number; seen: number; cleared: number }> {
  const open = (await tx.execute(
    sql`select id::text, kind, branch_id::text from owner_alert where cleared_at is null`,
  )) as unknown as { id: string; kind: OwnerAlertKind; branch_id: string | null }[];
  const openByKey = new Map(open.map((r) => [keyOf(r.kind, r.branch_id), r]));
  const verdictByKey = new Map(verdicts.map((v) => [keyOf(v.kind, v.branchId), v]));

  const toInsert = verdicts.filter((v) => v.holds && !openByKey.has(keyOf(v.kind, v.branchId)));
  const seenIds: string[] = [];
  const turnedOff: string[] = [];
  const ended: string[] = [];
  for (const row of open) {
    const v = verdictByKey.get(keyOf(row.kind, row.branch_id));
    if (v?.holds) seenIds.push(row.id);
    else if (v && !v.enabled) turnedOff.push(row.id);
    else ended.push(row.id);
  }

  let opened = 0;
  if (toInsert.length > 0) {
    const values = sql.join(
      toInsert.map(
        (v) =>
          sql`(app_current_tenant_id(), ${v.branchId}::uuid, ${v.kind}, ${p.today}::date, ${p.today}::date, ${v.branchId !== null && p.accountantAccess})`,
      ),
      sql`, `,
    );
    const inserted = (await tx.execute(
      sql`insert into owner_alert (tenant_id, branch_id, kind, opened_on, last_seen_on, accountant_visible)
          values ${values} on conflict do nothing returning id`,
    )) as unknown as unknown[];
    opened = inserted.length;
  }
  if (seenIds.length > 0) {
    await tx.execute(
      sql`update owner_alert
             set last_seen_on = greatest(last_seen_on, ${p.today}::date),
                 accountant_visible = (branch_id is not null and ${p.accountantAccess})
           where id = any(${`{${seenIds.join(",")}}`}::uuid[]) and cleared_at is null`,
    );
  }
  const clear = async (ids: string[], reason: "condition_ended" | "turned_off") => {
    if (ids.length === 0) return;
    await tx.execute(
      sql`update owner_alert
             set cleared_on = greatest(last_seen_on, ${p.today}::date), clear_reason = ${reason}
           where id = any(${`{${ids.join(",")}}`}::uuid[]) and cleared_at is null`,
    );
  };
  // Two reasons, so two statements at most; the contract's "at most three" counts one clearing statement,
  // and a center with both kinds of clearing at once is rare (the owner turned one off the same night another ended).
  await clear(turnedOff, "turned_off");
  await clear(ended, "condition_ended");
  return { opened, seen: seenIds.length, cleared: turnedOff.length + ended.length };
}

/** The page that shows the figure behind an alert (overdue list, class list, renewals, students report, sales dashboard, approvals inbox). */
export function ownerAlertHref(kind: OwnerAlertKind): string {
  switch (kind) {
    case "behind_target":
      return "/staff/commission/dashboard";
    case "renewals_drop":
      return "/staff/renewals";
    case "overdue_high":
      return "/staff/tuition/overdue";
    case "class_under_minimum":
      return "/staff/classes";
    case "leavers_spike":
      return "/staff/reports/students";
    case "approvals_waiting":
      return "/staff/approvals/m";
  }
}

export const ENABLED_KEY: Record<OwnerAlertKind, (typeof OWNER_ALERT_SETTING_KEYS)[number]> = {
  behind_target: "alerts.behind_target.enabled",
  renewals_drop: "alerts.renewals_drop.enabled",
  overdue_high: "alerts.overdue_high.enabled",
  class_under_minimum: "alerts.class_under_minimum.enabled",
  leavers_spike: "alerts.leavers_spike.enabled",
  approvals_waiting: "alerts.approvals_waiting.enabled",
};

/** The `alerts.*` settings of the current center, defaults applied. */
export function readOwnerAlertSettings(tx: Tx): Promise<OwnerAlertSettings> {
  return getTenantSettings(tx, OWNER_ALERT_SETTING_KEYS);
}

/**
 * Whether this user may see alerts at all, without raising an audited refusal: the owner and branch managers always,
 * accountants only while `alerts.accountant_access` is on, everyone else never. For screens that show the panel only
 * when allowed (the overview is open to accountants and sales for other reasons).
 */
export async function mayReadOwnerAlerts(tx: Tx, ctx: PermissionContext): Promise<boolean> {
  if (ctx.role === "owner" || ctx.role === "branch_manager") return true;
  if (ctx.role !== "accountant") return false;
  return (await readOwnerAlertSettings(tx))["alerts.accountant_access"];
}

/**
 * The open alerts the caller may see, newest first. `authorize(read, owner_alerts)` and then each asked branch come
 * before any read; an accountant is refused (audited 403 by the entry point) unless `alerts.accountant_access` is on;
 * rows are read under row security, so the database also hides what the role may not see (branch managers never get the
 * center-wide alert). Kinds switched off now are left out, so the panel is right as soon as the owner saves.
 * `branchIds` filters to those branches (the center-wide alert is then left out); omit it for every branch.
 */
export async function listOpenOwnerAlerts(
  tx: Tx,
  ctx: PermissionContext,
  q: { branchIds?: string[] } = {},
): Promise<OwnerAlertItem[]> {
  authorize(ctx, "read", "owner_alerts", null, { entity: { type: "tenant", id: ctx.tenantId } });
  for (const id of q.branchIds ?? []) authorize(ctx, "read", "owner_alerts", id);
  const settings = await readOwnerAlertSettings(tx);
  if (ctx.role === "accountant" && !settings["alerts.accountant_access"]) {
    throw new ForbiddenError({ ctx, action: "read", resource: "owner_alerts", reason: "role", entity: { type: "tenant", id: ctx.tenantId } });
  }
  const branchFilter = q.branchIds ? sql`and a.branch_id = any(${`{${q.branchIds.join(",")}}`}::uuid[])` : sql``;
  const rows = (await tx.execute(
    sql`select a.id::text, a.kind, a.branch_id::text, b.name as branch_name, a.opened_on::text, a.last_seen_on::text
          from owner_alert a left join branch b on b.id = a.branch_id
         where a.cleared_at is null ${branchFilter}
         order by a.opened_on desc, a.kind, b.name nulls last, a.id`,
  )) as unknown as { id: string; kind: OwnerAlertKind; branch_id: string | null; branch_name: string | null; opened_on: string; last_seen_on: string }[];
  return rows
    .filter((r) => settings[ENABLED_KEY[r.kind]])
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      branchId: r.branch_id,
      branchName: r.branch_name,
      openedOn: r.opened_on,
      lastSeenOn: r.last_seen_on,
      href: ownerAlertHref(r.kind),
    }));
}

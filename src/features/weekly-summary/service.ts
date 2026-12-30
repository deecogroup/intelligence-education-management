// Weekly owner summary, service (issue #162, ADR 0023, architecture.md "Migrated: weekly owner summary"). No
// "server-only" marker: the message worker (run by tsx outside Next) imports it.
// - buildOwnerWeeklySummary: totals of one week, read as the system actor when the email is built. Nothing is stored.
// - renderOwnerWeeklySummary: pure; the payload has no name, branch or id, so none can reach the text.
import { sql } from "drizzle-orm";
import { createTranslator } from "next-intl";
import vi from "../../../messages/vi.json";
import type { Tx } from "@/db";
import { OWNER_ALERT_KINDS, type OwnerAlertKind } from "@/db/schema";
import { OWNER_APPROVAL_TYPES, type OwnerApprovalType } from "@/features/owner-approvals/types";
import { ENABLED_KEY, readOwnerAlertSettings } from "@/features/owner-alerts/service";
import type { Locale } from "@/i18n/config";
import { env } from "@/lib/env";
import { formatDateRange } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { readPortalOrigin } from "@/lib/messaging/queue/portal-link";
import type { OwnerWeeklySummary } from "./types";

/** Where the email's link opens: the center's overview, which needs the owner's sign-in (no token). */
export const OVERVIEW_PATH = "/staff/overview";

type MeasureRow = {
  collected_vnd: string | number;
  collected_before_vnd: string | number;
  new_enrolments: number;
  new_enrolments_before: number;
  leavers: number;
  leavers_before: number;
  marks: number;
  attended: number;
  marks_before: number;
  attended_before: number;
  overdue_vnd: string | number;
  overdue_count: number;
  renewals_open: number;
  approvals_discount: number;
  approvals_refund: number;
  approvals_commission_statement: number;
  approvals_pay_statement: number;
  approvals_promotion_draft: number;
};

/** A bigint column as a safe integer (đồng amounts stay far below 2^53). */
function safeInt(v: string | number): number {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new RangeError("weekly summary figure is not a safe integer");
  return n;
}

/** Whole percent, half up; null when nothing was marked. */
export function attendancePercent(attended: number, marks: number): number | null {
  if (marks <= 0) return null;
  return Math.floor((attended * 200 + marks) / (marks * 2));
}

/** `YYYY-MM-DD` moved by `days` (calendar arithmetic only). */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Reads the figures of the week starting on `weekStart` (a Monday whose week has ended) for the current center. Must run in
 * a system-actor transaction of that center: app_owner_weekly_summary_measures refuses every other actor. Alerts and
 * approvals are left null while their feature flags are off, so the email leaves those sections out.
 */
export async function buildOwnerWeeklySummary(
  tx: Tx,
  p: { tenantId: string; centerName: string; weekStart: string },
  /** Whether discount requests are in (FEATURE_MANUAL_DISCOUNTS); read from the environment when omitted. */
  deps: { discountsEnabled?: boolean } = {},
): Promise<OwnerWeeklySummary> {
  const origin = await readPortalOrigin(tx, env().APP_ROOT_DOMAIN);
  // No subdomain: nothing to link to (an unexpected state; the delivery records an attempt and retries).
  if (!origin) throw new Error("the center has no subdomain");

  const [m] = (await tx.execute(
    sql`select * from app_owner_weekly_summary_measures(${p.weekStart}::date)`,
  )) as unknown as MeasureRow[];
  if (!m) throw new Error("weekly summary measures returned no row");

  let openAlerts: OwnerWeeklySummary["openAlerts"] = null;
  if (env().FEATURE_OWNER_ALERTS === "on") {
    const settings = await readOwnerAlertSettings(tx);
    const rows = (await tx.execute(
      sql`select kind, count(*)::int as n from owner_alert
           where tenant_id = ${p.tenantId}::uuid and cleared_at is null group by kind`,
    )) as unknown as { kind: OwnerAlertKind; n: number }[];
    const byKind = new Map(rows.map((r) => [r.kind, r.n]));
    // Kinds the owner switched off are left out, as on the alert panel; fixed order.
    openAlerts = OWNER_ALERT_KINDS.filter((k) => settings[ENABLED_KEY[k]] && (byKind.get(k) ?? 0) > 0).map((kind) => ({
      kind,
      count: byKind.get(kind)!,
    }));
  }

  let approvals: OwnerWeeklySummary["approvals"] = null;
  if (env().FEATURE_OWNER_APPROVALS === "on") {
    const byType: Record<OwnerApprovalType, number> = {
      // The owner's inbox leaves discount requests out while FEATURE_MANUAL_DISCOUNTS is off; the email matches it (ADR 0023 §4).
      discount: (deps.discountsEnabled ?? env().FEATURE_MANUAL_DISCOUNTS === "on") ? m.approvals_discount : 0,
      refund: m.approvals_refund,
      commission_statement: m.approvals_commission_statement,
      pay_statement: m.approvals_pay_statement,
      promotion_draft: m.approvals_promotion_draft,
    };
    approvals = { total: OWNER_APPROVAL_TYPES.reduce((n, t) => n + byType[t], 0), byType };
  }

  return {
    centerName: p.centerName.trim(),
    weekStart: p.weekStart,
    weekEnd: addDays(p.weekStart, 6),
    figures: {
      collectedVnd: { value: safeInt(m.collected_vnd), before: safeInt(m.collected_before_vnd) },
      newEnrolments: { value: m.new_enrolments, before: m.new_enrolments_before },
      leavers: { value: m.leavers, before: m.leavers_before },
      attendancePercent: {
        value: attendancePercent(m.attended, m.marks),
        before: attendancePercent(m.attended_before, m.marks_before),
      },
    },
    now: { overdueVnd: safeInt(m.overdue_vnd), overdueCount: m.overdue_count, renewalsOpen: m.renewals_open },
    openAlerts,
    approvals,
    overviewUrl: `${origin}${OVERVIEW_PATH}`,
  };
}

/**
 * The email text, from `messageTemplates.staffEmail.weeklySummary` (Vietnamese). Plain text. Only totals, the center's
 * name and the link go in. A section whose payload is null is left out.
 */
export function renderOwnerWeeklySummary(summary: OwnerWeeklySummary, locale: Locale): { subject: string; text: string } {
  const t = createTranslator({ locale, messages: vi, namespace: "messageTemplates.staffEmail.weeklySummary" });
  const range = formatDateRange(summary.weekStart, summary.weekEnd);
  const centerName = summary.centerName.trim();
  const f = summary.figures;
  const before = (v: string) => t("before", { value: v });
  const count = (n: number) => String(n);
  const pct = (n: number | null) => (n === null ? t("attendanceNone") : t("percent", { value: n }));

  const lines: string[] = [t("greeting"), "", t("intro", { centerName, range }), ""];
  lines.push(t("figuresTitle"));
  lines.push(t("collected", { value: formatVnd(f.collectedVnd.value), before: before(formatVnd(f.collectedVnd.before)) }));
  lines.push(t("newEnrolments", { value: count(f.newEnrolments.value), before: before(count(f.newEnrolments.before)) }));
  lines.push(t("leavers", { value: count(f.leavers.value), before: before(count(f.leavers.before)) }));
  lines.push(t("attendance", { value: pct(f.attendancePercent.value), before: before(pct(f.attendancePercent.before)) }));
  lines.push("", t("nowTitle"));
  lines.push(t("overdue", { amount: formatVnd(summary.now.overdueVnd), count: summary.now.overdueCount }));
  lines.push(t("renewals", { count: summary.now.renewalsOpen }));

  if (summary.openAlerts) {
    lines.push("", t("alertsTitle"));
    if (summary.openAlerts.length === 0) lines.push(t("alertsNone"));
    for (const a of summary.openAlerts) lines.push(t("alertLine", { kind: t(`alertKind.${a.kind}`), count: a.count }));
  }
  if (summary.approvals) {
    lines.push("", t("approvalsTitle"));
    if (summary.approvals.total === 0) lines.push(t("approvalsNone"));
    else {
      lines.push(t("approvalsTotal", { count: summary.approvals.total }));
      for (const type of OWNER_APPROVAL_TYPES) {
        const n = summary.approvals.byType[type];
        if (n > 0) lines.push(t("approvalLine", { type: t(`approvalType.${type}`), count: n }));
      }
    }
  }
  lines.push("", t("link", { url: summary.overviewUrl }), "", t("closing", { centerName }));
  return { subject: t("subject", { centerName, range }), text: lines.join("\n") };
}

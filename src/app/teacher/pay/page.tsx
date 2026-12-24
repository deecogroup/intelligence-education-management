import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { ColumnTrend, type ColumnTrendBar } from "@/components/charts/column-trend";
import { DashboardPanel, PanelGrid } from "@/components/charts/dashboard-panel";
import { DashboardHeader } from "@/components/charts/filter-bar";
import { changeText, compactVnd, periodChange, type PeriodChange } from "@/components/charts/figures";
import { KpiRow, KpiTile, type KpiDelta } from "@/components/charts/kpi-tile";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { NotTeacherPayState, NoTeacherProfileState } from "@/components/timetable/teacher-states";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { getOwnTeacherId } from "@/features/pay-rates/service";
import { countMyTaughtSessions, listMyPayStatements } from "@/features/payroll/my-pay";
import { myPayBarLabels, myPayBranchTotals, myPayTrend } from "@/features/payroll/my-pay-trend";
import { requireStaff } from "@/lib/auth";
import { formatDateRange } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { checkPageAccess } from "@/lib/permissions";

// "Lương của tôi" (issue #143 AC3): the signed-in teacher's own approved months, newest first, each with the month's
// total and the amount per branch. Drafts never appear. Their own login only (the profile's linked login decides);
// the database shows nobody else's pay. Roles that may read teacher pay (owner, branch managers, accountants, HR;
// roles.md) but have no linked teacher profile see the not-a-teacher state with a link to the payroll screen (#317: not a
// 403 and not audited, they may read this pay there); sales are refused (403, audited).
// Phone-first. Issue #327: above the list, a vertical bar trend of the last six
// approved months (the month total only; the branch parts stay in the list, which is also the text alternative) and the
// change of the latest month against the one before. Built from the same rows as the list, so a draft never gets a bar.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

export default function TeacherPayPage() {
  return (
    <Suspense>
      <TeacherPay />
    </Suspense>
  );
}

async function TeacherPay() {
  const session = await requireStaff();
  const t = await getTranslations("myPay");
  const tc = await getTranslations("payroll.charts");
  const r = await getTranslations("reportDashboard");
  const short = (n: number) => {
    const c = compactVnd(n);
    return (n < 0 ? "−" : "") + tc(`compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const delta = (c: PeriodChange, money: boolean): KpiDelta => {
    const x = changeText(c);
    if (x.kind === "previousZero") return { direction: "previousZero", text: r("previousZero"), srText: r("srPreviousZero"), tone: "neutral" };
    if (x.kind === "none") return { direction: "flat", text: r("deltaPercent", { sign: "", percent: 0 }), srText: r("srFlat"), tone: "neutral" };
    const sign = x.kind === "up" ? "+" : "−";
    const amount = money ? formatVnd(x.change) : number.format(x.change);
    return {
      direction: x.kind,
      text: r("deltaPercent", { sign, percent: number.format(x.percent) }),
      srText: r(x.kind === "up" ? "srUp" : "srDown", { amount, percent: number.format(x.percent) }),
      tone: x.kind === "up" ? "good" : "bad",
    };
  };
  if (!(await checkPageAccess(session, "read", "teacher_pay", undefined, { subjectUserId: session.userId }))) {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const data = await withTenant(session.ctx, async (tx) => {
    const teacherId = await getOwnTeacherId(tx, session);
    if (!teacherId) return { kind: session.role === "teacher" ? ("no_profile" as const) : ("not_teacher" as const) };
    const result = await listMyPayStatements({ tx }, session);
    if (!result.ok) throw new Error(`my pay failed: ${result.error.code}`);
    // Sessions taught: the latest two months only (two calls, never one per month).
    const sessions = await countMyTaughtSessions({ tx }, session, result.data.periods.slice(0, 2).map((p) => p.periodId));
    return { kind: "ok" as const, periods: result.data.periods, sessions };
  });
  if (data.kind !== "ok") {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        {data.kind === "no_profile" ? <NoTeacherProfileState /> : <NotTeacherPayState />}
      </div>
    );
  }
  const trend = myPayTrend(data.periods);
  const barLabels = myPayBarLabels(trend?.bars ?? []);
  const bars: ColumnTrendBar[] = (trend?.bars ?? []).map((b, i) => ({
    key: b.periodId,
    shortLabel: barLabels[i],
    value: b.totalVnd,
    valueText: short(b.totalVnd),
    href: `/teacher/pay/${b.periodId}`,
    ariaLabel: t("trend.barLabel", { period: formatDateRange(b.startsOn, b.endsOn), amount: formatVnd(b.totalVnd) }),
    testId: `my-pay-bar-${b.periodId}`,
  }));
  const [latest, before] = data.periods;
  const spark = (trend?.bars ?? []).map((b) => b.totalVnd);
  const sparkLabel = (v: number[]) => r("sparkSummary", { count: v.length, from: short(v[0]), to: short(v[v.length - 1]) });
  const sessionsNow = latest ? (data.sessions.get(latest.periodId) ?? 0) : 0;
  const sessionsBefore = before ? data.sessions.get(before.periodId) : undefined;
  const branches = myPayBranchTotals(data.periods);
  const branchItems: BarListItem[] = branches.length > 1 ? branches.map((b) => ({
    key: b.branchId,
    label: b.branchName,
    value: b.totalVnd,
    valueText: short(b.totalVnd),
    href: b.totalVnd > 0 ? `/teacher/pay/${b.periodId}` : null,
    ariaLabel: t("branches.label", { branch: b.branchName, amount: formatVnd(b.totalVnd) }),
    testId: `my-pay-branch-${b.branchId}`,
  })) : [];
  return (
    <div className="flex flex-col gap-4">
      <DashboardHeader title={t("title")} subtitle={t("intro")} testId="my-pay-header" />
      {!latest ? (
        <EmptyState title={t("emptyTitle")} description={t("emptyBody")} />
      ) : (
        <>
          <KpiRow testId="my-pay-kpis">
            <KpiTile
              testId="my-pay-kpi-latest"
              label={t("tiles.latest")}
              note={t("tiles.latestNote", { period: formatDateRange(latest.startsOn, latest.endsOn) })}
              value={short(latest.totalVnd)}
              valueFull={formatVnd(latest.totalVnd)}
              delta={before ? delta(periodChange(latest.totalVnd, before.totalVnd), true) : undefined}
              spark={spark}
              sparkLabel={sparkLabel(spark)}
              href={`/teacher/pay/${latest.periodId}`}
            />
            <KpiTile
              testId="my-pay-kpi-sessions"
              label={t("tiles.sessions")}
              note={t("tiles.sessionsNote")}
              value={number.format(sessionsNow)}
              delta={sessionsBefore === undefined ? undefined : delta(periodChange(sessionsNow, sessionsBefore), false)}
              href={`/teacher/pay/${latest.periodId}`}
            />
          </KpiRow>
          <DashboardPanel testId="my-pay-trend" title={t("trend.title")} subtitle={t("trend.subtitle")}>
            <ColumnTrend series={{ label: t("trend.series"), color: "chart-1", pattern: "solid" }} bars={bars} caption={t("trend.caption")} testId="my-pay-chart" />
          </DashboardPanel>
          {branchItems.length > 0 ? (
            <PanelGrid>
              <DashboardPanel testId="my-pay-branches" title={t("branches.title")} subtitle={t("branches.subtitle")}>
                <BarList framed={false} items={branchItems} caption={t("branches.caption")} testId="my-pay-branches-list" />
              </DashboardPanel>
            </PanelGrid>
          ) : null}
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold">{t("trend.listTitle")}</h2>
            <p className="text-sm text-muted-foreground">{t("trend.listHint")}</p>
          </div>
          <ul className="flex flex-col gap-3" data-testid="my-pay-list">
            {data.periods.map((p) => (
              <li key={p.periodId}>
                <Link href={`/teacher/pay/${p.periodId}`} className="flex min-h-touch flex-col gap-2 rounded-lg border p-4 hover:bg-muted" data-testid="my-pay-period" data-period-id={p.periodId}>
                  <span className="flex items-center justify-between gap-3">
                    <span className="font-medium">{t("period", { period: formatDateRange(p.startsOn, p.endsOn) })}</span>
                    <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  </span>
                  <span className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm text-muted-foreground">{t("total")}</span>
                    <span className="text-lg font-semibold tabular-nums" data-testid="my-pay-period-total">
                      {formatVnd(p.totalVnd)}
                    </span>
                  </span>
                  {p.parts.length > 1 && (
                    <ul className="flex flex-col gap-0.5 text-sm text-muted-foreground">
                      {p.parts.map((part) => (
                        <li key={part.statementId} className="flex justify-between gap-2">
                          <span>{part.branchName}</span>
                          <span className="tabular-nums">{formatVnd(part.totalVnd)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

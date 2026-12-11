import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ColumnTrend, type ColumnTrendBar } from "@/components/charts/column-trend";
import { changeText, compactVnd } from "@/components/charts/figures";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { NotTeacherState, NoTeacherProfileState } from "@/components/timetable/teacher-states";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { getOwnTeacherId } from "@/features/pay-rates/service";
import { listMyPayStatements } from "@/features/payroll/my-pay";
import { myPayBarLabels, myPayTrend } from "@/features/payroll/my-pay-trend";
import { requireStaff } from "@/lib/auth";
import { formatDateRange } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { checkPageAccess } from "@/lib/permissions";

// "Lương của tôi" (issue #143 AC3): the signed-in teacher's own approved months, newest first, each with the month's
// total and the amount per branch. Drafts never appear. Their own login only (the profile's linked login decides);
// the database shows nobody else's pay. Roles that may read teacher pay (owner, branch managers, accountants, HR;
// roles.md) but have no linked teacher profile are pointed to the teacher list; sales are refused (403, audited).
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
  const short = (n: number) => {
    const c = compactVnd(n);
    return (n < 0 ? "−" : "") + tc(`compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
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
    return { kind: "ok" as const, periods: result.data.periods };
  });
  if (data.kind !== "ok") {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        {data.kind === "no_profile" ? <NoTeacherProfileState /> : <NotTeacherState />}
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
  const change = trend?.change ? changeText(trend.change) : null;
  const changeMessage = (money: (n: number) => string) =>
    change && (change.kind === "up" || change.kind === "down") ? tc(change.kind === "up" ? "changeUp" : "changeDown", { change: money(change.change), percent: change.percent }) : null;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        {heading}
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
      </div>
      {data.periods.length === 0 ? (
        <EmptyState title={t("emptyTitle")} description={t("emptyBody")} />
      ) : (
        <>
          <section aria-label={t("trend.caption")} className="flex flex-col gap-3" data-testid="my-pay-trend">
            {change ? (
              <p className="text-sm" data-testid="my-pay-change">
                {change.kind === "previousZero" ? (
                  tc("previousZero")
                ) : change.kind === "none" ? (
                  tc("changeNone")
                ) : (
                  <>
                    <span aria-hidden="true" className="font-medium">
                      {change.kind === "up" ? "▲ " : "▼ "}
                      {changeMessage(short)}
                    </span>
                    <span className="sr-only">{changeMessage(formatVnd)}</span>
                  </>
                )}
              </p>
            ) : null}
            <ColumnTrend series={{ label: t("trend.series"), color: "chart-1", pattern: "solid" }} bars={bars} caption={t("trend.caption")} testId="my-pay-chart" />
          </section>
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold">{t("trend.listTitle")}</h2>
            <p className="text-sm text-muted-foreground">{t("trend.listHint")}</p>
          </div>
          <ul className="flex flex-col gap-3">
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

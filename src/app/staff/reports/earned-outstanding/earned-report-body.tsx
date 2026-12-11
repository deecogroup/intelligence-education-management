import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import type { EarnedView } from "@/features/finance-reports/earned-chart";
import type { EarnedOutstandingReport } from "@/features/finance-reports/service";
import { formatVnd } from "@/lib/format/money";
import { EarnedCharts } from "./earned-charts";

// The body of the earned and outstanding report: no data in the month shows the empty state (and, when
// tuition is overdue, the overdue total with its link), never empty charts (#323 AC7); otherwise the charts.
// Synchronous so a render test covers the choice without a database.
type Props = {
  report: EarnedOutstandingReport;
  view: EarnedView;
  currentMonth: string;
  today: string;
  showBranch: boolean;
  tableOpen: boolean;
  tables: ReactNode;
  /** The overdue list, already filtered to the same branch (`/staff/tuition/overdue` plus its query). */
  overdueHref: string;
};

export function EarnedReportBody({
  report,
  view,
  currentMonth,
  today,
  showBranch,
  tableOpen,
  tables,
  overdueHref,
}: Props) {
  const t = useTranslations("earnedOutstanding");
  if (report.rows.length === 0) {
    return (
      <>
        <EmptyState
          title={t("empty.title")}
          description={t("empty.description")}
        />
        {report.overdue.total.enrolmentCount > 0 ? (
          <p
            className="text-sm font-medium tabular-nums"
            data-testid="earned-overdue-total"
          >
            <Link href={overdueHref} className="underline underline-offset-4">
              {t("overdue.totalLine", {
                amount: formatVnd(report.overdue.total.amountVnd),
                students: report.overdue.total.studentCount,
              })}
            </Link>
          </p>
        ) : null}
      </>
    );
  }
  return (
    <EarnedCharts
      report={report}
      view={view}
      currentMonth={currentMonth}
      today={today}
      showBranch={showBranch}
      tableOpen={tableOpen}
      tables={tables}
      overdueHref={overdueHref}
    />
  );
}

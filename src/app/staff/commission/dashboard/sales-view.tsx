import Link from "next/link";
import { useTranslations } from "next-intl";
import { cardChanges, monthlyFigures, type TrendView } from "@/features/sales-dashboard/trend";
import type { BranchDashboard, EnrolmentCounts, SalesTrend } from "@/features/sales-dashboard/types";
import { formatVnd } from "@/lib/format/money";
import { LeaderboardList, SourceList, StageList, TrendCharts } from "./charts";
import { KindTiles, ProgressCard, useShortVnd } from "./parts";
import { BoardTable, Folded, MonthlyTable, SourceTable, StageTable } from "./tables";

// A salesperson's own figures, phone first (one column at 375 px; issue #164, #324). Only the caller's own figures
// are ever passed in (the trend read is narrowed to them in the database); the leaderboard has names and ranks,
// no amounts, no bar length and no links.
export function SalesBranch({
  branch,
  showBranchName,
  counts,
  canSetTargets,
  trend,
  view,
}: {
  branch: BranchDashboard;
  showBranchName: boolean;
  counts: EnrolmentCounts;
  canSetTargets: boolean;
  trend: SalesTrend;
  view: TrendView;
}) {
  const t = useTranslations("salesDashboard");
  const short = useShortVnd();
  const me = branch.people[0];
  if (!me) return null;
  const id = branch.branchId;
  const monthly = monthlyFigures(trend, { branchId: id, salesUserId: me.salesUserId }, counts);
  const changes = cardChanges(monthly, {
    revenueVnd: me.revenueVnd,
    enrolments: me.enrolments,
    newEnrolments: me.byKind.new.enrolments,
    renewalEnrolments: me.byKind.renewal.enrolments,
  });
  const previous = monthly[monthly.length - 2]?.month;
  const leadScope = { branchId: id, assigned: "me" };
  const setTarget = canSetTargets ? (
    <Link href="/staff/commission/targets" className="text-sm text-primary underline-offset-4 hover:underline">
      {t("cards.setTarget")}
    </Link>
  ) : undefined;
  return (
    <section className="flex flex-col gap-4" aria-label={showBranchName ? branch.branchName : t("titleMine")} data-testid={`sd-branch-${id}`}>
      {showBranchName ? <h2 className="text-lg font-semibold">{branch.branchName}</h2> : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <ProgressCard
          title={t("cards.revenue")}
          actual={me.revenueVnd}
          target={me.revenueTargetVnd}
          format={formatVnd}
          change={changes.revenue}
          changeShort={short}
          testId="sd-revenue"
          noTargetAction={setTarget}
        />
        <ProgressCard
          title={t("cards.enrolments")}
          actual={me.enrolments}
          target={me.enrolmentTarget}
          format={(n) => t("cards.enrolmentCount", { count: n })}
          change={changes.enrolments}
          changeShort={(n) => String(n)}
          testId="sd-enrolments"
          noTargetAction={setTarget}
        />
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">{counts === "new_only" ? t("cards.countedNote") : t("cards.countedBoth")}</p>
      <KindTiles
        byKind={me.byKind}
        testId="sd-kinds"
        changes={{
          new: changes.newEnrolments,
          renewal: changes.renewalEnrolments,
        }}
      />
      {previous ? (
        <p className="-mt-2 text-xs text-muted-foreground" data-testid="sd-previous-period">
          {t("charts.previousPeriod", {
            month: Number(previous.slice(5)),
            year: previous.slice(0, 4),
          })}
        </p>
      ) : null}
      <TrendCharts figures={monthly} view={view} tid={id} />
      <section aria-labelledby={`sd-pipeline-${id}`} className="flex flex-col gap-2">
        <h3 id={`sd-pipeline-${id}`} className="text-base font-semibold">
          {t("pipeline.title")}
        </h3>
        <p className="text-xs text-muted-foreground">{t("pipeline.note")}</p>
        <StageList stages={me.pipeline} scope={leadScope} emptyTitle={t("pipeline.empty.title")} testId="sd-pipeline" />
      </section>
      <section aria-labelledby={`sd-conversion-${id}`} className="flex flex-col gap-2">
        <h3 id={`sd-conversion-${id}`} className="text-base font-semibold">
          {t("conversion.title")}
        </h3>
        <p className="text-xs text-muted-foreground">{t("conversion.note")}</p>
        <SourceList rows={me.conversion} scope={leadScope} testId="sd-conversion" />
      </section>
      <section aria-labelledby={`sd-board-${id}`} className="flex flex-col gap-2">
        <h3 id={`sd-board-${id}`} className="text-base font-semibold">
          {t("leaderboard.title")}
        </h3>
        <LeaderboardList entries={branch.leaderboard} showAmounts={false} branchId={id} view={view} testId="sd-leaderboard" notRanked={me.rank === null} />
      </section>
      <Folded id={`sd-data-${id}`} testId={`sd-data-${id}`}>
        <MonthlyTable figures={monthly} currentMonth={view.currentMonth} tid={id} />
        <StageTable stages={me.pipeline} tid={id} />
        <SourceTable rows={me.conversion} tid={id} />
        <BoardTable entries={branch.leaderboard} showAmounts={false} tid={id} />
      </Folded>
    </section>
  );
}

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { BranchDashboard, EnrolmentCounts } from "@/features/sales-dashboard/types";
import { formatVnd } from "@/lib/format/money";
import { ConversionList, KindTiles, Leaderboard, ProgressCard, StageBars } from "./parts";

// A salesperson's own figures, phone first (one column at 375 px). Only the caller's own figures are
// ever passed in; the leaderboard has names and ranks, no amounts.
export function SalesBranch({ branch, showBranchName, counts, canSetTargets }: { branch: BranchDashboard; showBranchName: boolean; counts: EnrolmentCounts; canSetTargets: boolean }) {
  const t = useTranslations("salesDashboard");
  const me = branch.people[0];
  if (!me) return null;
  const id = branch.branchId;
  const setTarget = canSetTargets ? (
    <Link href="/staff/commission/targets" className="text-sm text-primary underline-offset-4 hover:underline">
      {t("cards.setTarget")}
    </Link>
  ) : undefined;
  return (
    <section className="flex flex-col gap-4" aria-label={showBranchName ? branch.branchName : t("titleMine")} data-testid={`sd-branch-${id}`}>
      {showBranchName ? <h2 className="text-lg font-semibold">{branch.branchName}</h2> : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <ProgressCard title={t("cards.revenue")} actual={me.revenueVnd} target={me.revenueTargetVnd} format={formatVnd} testId="sd-revenue" noTargetAction={setTarget} />
        <ProgressCard title={t("cards.enrolments")} actual={me.enrolments} target={me.enrolmentTarget} format={(n) => t("cards.enrolmentCount", { count: n })} testId="sd-enrolments" noTargetAction={setTarget} />
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">{counts === "new_only" ? t("cards.countedNote") : t("cards.countedBoth")}</p>
      <KindTiles byKind={me.byKind} testId="sd-kinds" />
      <section aria-labelledby={`sd-pipeline-${id}`} className="flex flex-col gap-2">
        <h3 id={`sd-pipeline-${id}`} className="text-base font-semibold">
          {t("pipeline.title")}
        </h3>
        <p className="text-xs text-muted-foreground">{t("pipeline.note")}</p>
        <StageBars stages={me.pipeline} emptyTitle={t("pipeline.empty.title")} testId="sd-pipeline" />
      </section>
      <section aria-labelledby={`sd-conversion-${id}`} className="flex flex-col gap-2">
        <h3 id={`sd-conversion-${id}`} className="text-base font-semibold">
          {t("conversion.title")}
        </h3>
        <p className="text-xs text-muted-foreground">{t("conversion.note")}</p>
        <ConversionList rows={me.conversion} testId="sd-conversion" />
      </section>
      <section aria-labelledby={`sd-board-${id}`} className="flex flex-col gap-2">
        <h3 id={`sd-board-${id}`} className="text-base font-semibold">
          {t("leaderboard.title")}
        </h3>
        <Leaderboard entries={branch.leaderboard} showAmounts={false} testId="sd-leaderboard" notRanked={me.rank === null} />
      </section>
    </section>
  );
}

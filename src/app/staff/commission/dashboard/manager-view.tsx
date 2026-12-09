import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { conversionPercent, openLeads } from "@/features/sales-dashboard/compute";
import { dashboardQuery } from "@/features/sales-dashboard/params";
import type { BranchDashboard, EnrolmentCounts, PersonFigures, SourceConversion } from "@/features/sales-dashboard/types";
import { progressPercent } from "@/features/sales-targets/form";
import { formatVnd } from "@/lib/format/money";
import { ConversionList, KindTiles, Leaderboard, ProgressCard, StageBars } from "./parts";

// Managers, accountants and the owner: a branch summary, a table per salesperson (desktop first; each
// row is a stacked card on a phone, one DOM for both widths), the pipeline and conversion panels and the
// leaderboard with amounts.
const GRID = "lg:grid lg:grid-cols-[minmax(0,1.7fr)_repeat(10,minmax(0,1fr))] lg:items-center lg:gap-2";

function Cell({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div role="cell" className={`flex items-baseline justify-between gap-3 lg:block ${className ?? ""}`}>
      <span className="text-xs text-muted-foreground lg:hidden">{label}</span>
      <span className="min-w-0 text-right break-words tabular-nums lg:text-left">{children}</span>
    </div>
  );
}

const sumConversion = (rows: SourceConversion[]) => ({ leads: rows.reduce((a, r) => a + r.leads, 0), enrolled: rows.reduce((a, r) => a + r.enrolled, 0) });

function TeamRow({ p, linkHref }: { p: PersonFigures; linkHref: string }) {
  const t = useTranslations("salesDashboard");
  const notSet = t("team.notSet");
  const revPct = progressPercent(p.revenueVnd, p.revenueTargetVnd);
  const conv = sumConversion(p.conversion);
  const convPct = conversionPercent(conv.enrolled, conv.leads);
  return (
    <div role="row" className={`flex flex-col gap-1 rounded-lg border bg-card p-3 text-sm lg:rounded-none lg:border-0 lg:border-b lg:bg-transparent lg:px-2 lg:py-2 lg:text-xs ${GRID}`} data-testid="sd-team-row" data-user-id={p.salesUserId}>
      <div role="cell" className="flex flex-wrap items-center gap-2 font-medium">
        <Link href={linkHref} className="min-w-0 break-words text-primary underline-offset-4 hover:underline" data-testid="sd-team-link">
          {p.salesName}
        </Link>
        {p.current ? null : <Badge variant="outline">{t("team.notCurrent")}</Badge>}
      </div>
      <Cell label={t("team.columns.revenue")}>{formatVnd(p.revenueVnd)}</Cell>
      <Cell label={t("team.columns.revenueTarget")}>{p.revenueTargetVnd === null ? notSet : formatVnd(p.revenueTargetVnd)}</Cell>
      <Cell label={t("team.columns.progress")}>{revPct === null ? notSet : `${revPct}%`}</Cell>
      <Cell label={t("team.columns.enrolments")}>{p.enrolments}</Cell>
      <Cell label={t("team.columns.enrolmentTarget")}>{p.enrolmentTarget === null ? notSet : p.enrolmentTarget}</Cell>
      <Cell label={t("team.columns.new")}>{p.byKind.new.enrolments}</Cell>
      <Cell label={t("team.columns.renewal")}>{p.byKind.renewal.enrolments}</Cell>
      <Cell label={t("team.columns.open")}>{openLeads(p.pipeline)}</Cell>
      <Cell label={t("team.columns.conversion")}>{convPct === null ? notSet : `${convPct}%`}</Cell>
      <Cell label={t("team.columns.rank")}>{p.rank === null ? t("team.notRanked") : p.rank}</Cell>
    </div>
  );
}

export function ManagerBranch({
  branch,
  month,
  branchFilter,
  focusId,
  counts,
  showBranchName,
  canSetTargets,
}: {
  branch: BranchDashboard;
  month: string;
  branchFilter: string | null;
  focusId: string | null;
  counts: EnrolmentCounts;
  showBranchName: boolean;
  canSetTargets: boolean;
}) {
  const t = useTranslations("salesDashboard");
  const total = branch.total;
  if (!total) return null;
  const focus = focusId ? branch.people.find((p) => p.salesUserId === focusId) : undefined;
  // A focused person: the cards show that person's figures (labelled as theirs), not the branch's.
  const figures = focus ?? total;
  const rows = focus ? [focus] : branch.people;
  const pipeline = focus ? focus.pipeline : total.pipeline;
  const conversion = focus ? focus.conversion : total.conversion;
  const id = branch.branchId;
  const setTarget = canSetTargets ? (
    <Link href="/staff/commission/targets" className="text-sm text-primary underline-offset-4 hover:underline">
      {t("cards.setTarget")}
    </Link>
  ) : undefined;
  const head = ["revenue", "revenueTarget", "progress", "enrolments", "enrolmentTarget", "new", "renewal", "open", "conversion", "rank"] as const;
  return (
    <section className="flex flex-col gap-5" aria-label={branch.branchName} data-testid={`sd-branch-${id}`}>
      {showBranchName ? <h2 className="text-lg font-semibold">{branch.branchName}</h2> : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <ProgressCard title={focus ? t("cards.revenueOf", { name: focus.salesName }) : t("cards.revenue")} actual={figures.revenueVnd} target={figures.revenueTargetVnd} format={formatVnd} testId="sd-revenue" noTargetAction={setTarget} />
        <ProgressCard title={focus ? t("cards.enrolmentsOf", { name: focus.salesName }) : t("cards.enrolments")} actual={figures.enrolments} target={figures.enrolmentTarget} format={(n) => t("cards.enrolmentCount", { count: n })} testId="sd-enrolments" noTargetAction={setTarget} />
        <div className="flex flex-col gap-2 sm:col-span-2 lg:col-span-1">
          <KindTiles byKind={figures.byKind} testId="sd-kinds" title={focus ? t("kinds.titleOf", { name: focus.salesName }) : undefined} />
          <p className="text-xs text-muted-foreground">{counts === "new_only" ? t("cards.countedNote") : t("cards.countedBoth")}</p>
        </div>
      </div>

      <section aria-labelledby={`sd-team-${id}`} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id={`sd-team-${id}`} className="text-base font-semibold">
            {focus ? t("team.focusTitle", { name: focus.salesName }) : t("team.title")}
          </h3>
          {focus ? (
            <Link href={`/staff/commission/dashboard${dashboardQuery({ month, branchId: branchFilter })}`} className="text-sm text-primary underline-offset-4 hover:underline" data-testid="sd-focus-back">
              {t("team.back")}
            </Link>
          ) : null}
        </div>
        {rows.length === 0 ? (
          <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{t("empty.title")}</p>
        ) : (
          <div role="table" aria-label={t("team.label")} className="flex flex-col gap-3 lg:gap-0 lg:rounded-lg lg:border" data-testid="sd-team-table">
            <div role="row" className={`hidden bg-muted/50 px-2 py-2 text-xs font-medium text-muted-foreground ${GRID}`}>
              <div role="columnheader">{t("team.columns.person")}</div>
              {head.map((h) => (
                <div key={h} role="columnheader">
                  {t(`team.columns.${h}`)}
                </div>
              ))}
            </div>
            {rows.map((p) => (
              <TeamRow key={p.salesUserId} p={p} linkHref={`/staff/commission/dashboard${dashboardQuery({ month, branchId: id, salesUserId: p.salesUserId })}`} />
            ))}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <section aria-labelledby={`sd-pipeline-${id}`} className="flex flex-col gap-2">
          <h3 id={`sd-pipeline-${id}`} className="text-base font-semibold">
            {t("pipeline.title")}
          </h3>
          <p className="text-xs text-muted-foreground">{t("pipeline.note")}</p>
          <StageBars stages={pipeline} unassigned={focus ? undefined : total.unassignedPipeline} emptyTitle={t("pipeline.empty.titleTeam")} testId="sd-pipeline" />
        </section>
        <section aria-labelledby={`sd-conversion-${id}`} className="flex flex-col gap-2">
          <h3 id={`sd-conversion-${id}`} className="text-base font-semibold">
            {t("conversion.title")}
          </h3>
          <p className="text-xs text-muted-foreground">{t("conversion.note")}</p>
          <ConversionList rows={conversion} testId="sd-conversion" />
        </section>
      </div>

      <section aria-labelledby={`sd-board-${id}`} className="flex flex-col gap-2">
        <h3 id={`sd-board-${id}`} className="text-base font-semibold">
          {t("leaderboard.title")}
        </h3>
        <Leaderboard entries={branch.leaderboard} showAmounts testId="sd-leaderboard" />
      </section>
    </section>
  );
}

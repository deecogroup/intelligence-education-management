import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { EmptyState } from "@/components/ui/empty-state";
import { conversionPercent } from "@/features/sales-dashboard/compute";
import { personHref, sourceLeadsHref, stageLeadsHref, type TrendView } from "@/features/sales-dashboard/trend";
import type { LeaderboardEntry, SourceConversion, StageCount } from "@/features/sales-dashboard/types";
import { formatVnd } from "@/lib/format/money";
import { useShortVnd } from "./parts";

// Sales dashboard bar lists (issues #324, #388, docs/specs/reports.md): the pipeline, the conversion by source and the
// leaderboard, each inside its own DashboardPanel (`framed={false}`). Server components, no client state. Money is
// compact on the bars and full in every accessible name and in the folded tables.

const percentOf = (n: number, all: number) => (all > 0 ? Math.round((n * 100) / all) : 0);

export function StageList({
  stages,
  scope,
  unassigned,
  emptyTitle,
  testId,
}: {
  stages: StageCount[];
  scope: { branchId: string; assigned: string | null };
  unassigned?: StageCount[];
  emptyTitle: string;
  testId: string;
}) {
  const t = useTranslations("salesDashboard");
  const tl = useTranslations("leads");
  const all = stages.reduce((a, s) => a + s.count, 0);
  if (all === 0) return <EmptyState title={emptyTitle} className="py-6" />;
  const unassignedCount = (unassigned ?? []).reduce((a, s) => a + s.count, 0);
  const items: BarListItem[] = stages.map((s) => {
    const href = stageLeadsHref(s.stage, s.count, scope);
    const args = {
      stage: tl(`stages.${s.stage}`),
      count: s.count,
      percent: percentOf(s.count, all),
    };
    return {
      key: s.stage,
      label: args.stage,
      value: s.count,
      valueText: t("barLists.stageValue", args),
      href,
      ariaLabel: t(href ? "barLists.stageLabelOpen" : "barLists.stageLabel", args),
      testId: `${testId}-${s.stage}`,
    };
  });
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <BarList framed={false} items={items} caption={t("barLists.stageCaption")} testId={`${testId}-chart`} />
      {unassignedCount > 0 ? (
        <p className="text-sm text-muted-foreground" data-testid={`${testId}-unassigned`}>
          {t("pipeline.unassigned")}: <span className="font-medium tabular-nums">{unassignedCount.toLocaleString("vi-VN")}</span>
        </p>
      ) : null}
    </div>
  );
}

export const sourceName = (r: SourceConversion, t: (k: string) => string, unknown: string) => r.name ?? (r.systemKey ? t(`sources.${r.systemKey}`) : unknown);

export function SourceList({ rows, scope, testId }: { rows: SourceConversion[]; scope: { branchId: string; assigned: string | null }; testId: string }) {
  const t = useTranslations("salesDashboard");
  const tl = useTranslations("leads");
  if (rows.length === 0) return <EmptyState title={t("conversion.empty")} className="py-6" />;
  const items: BarListItem[] = rows.map((r) => {
    const percent = conversionPercent(r.enrolled, r.leads);
    const source = sourceName(r, (k) => tl(k as "sources.walk_in"), t("conversion.unknownSource"));
    const href = sourceLeadsHref(r.leadSourceId, r.leads, scope);
    const args = {
      source,
      enrolled: r.enrolled,
      leads: r.leads,
      percent: percent ?? 0,
    };
    const label = percent === null ? (href ? "barLists.sourceLabelNoneOpen" : "barLists.sourceLabelNone") : href ? "barLists.sourceLabelOpen" : "barLists.sourceLabel";
    return {
      key: r.leadSourceId ?? "none",
      label: source,
      value: r.leads,
      valueText: percent === null ? t("conversion.rowNone", args) : t("conversion.row", args),
      href,
      ariaLabel: t(label, args),
      testId: `${testId}-row`,
    };
  });
  return (
    <div data-testid={testId}>
      <BarList framed={false} items={items} caption={t("barLists.sourceCaption")} testId={`${testId}-chart`} />
    </div>
  );
}

/**
 * The ranking as a bar list, sorted by rank (the service's order). Managers see the amounts (bar and compact label, full
 * amount in the accessible name) and each row opens that person's dashboard; sales see rank and name only: no amount, no
 * bar length, no link. The own row is marked with the word "Bạn" and an outline.
 */
export function LeaderboardList({
  entries,
  showAmounts,
  branchId,
  view,
  testId,
  notRanked,
}: {
  entries: LeaderboardEntry[];
  showAmounts: boolean;
  branchId: string;
  view: Pick<TrendView, "month" | "count">;
  testId: string;
  notRanked?: boolean;
}) {
  const t = useTranslations("salesDashboard");
  const short = useShortVnd();
  if (entries.length === 0) return <EmptyState title={t("leaderboard.empty")} className="py-6" />;
  // Keyed by rank (never by user id: a sales caller's page must not carry a colleague's id in its flight data).
  const items: BarListItem[] = entries.map((e, i) => {
    const amount = showAmounts ? e.revenueVnd : null;
    const href = amount !== null && e.salesUserId ? personHref(branchId, e.salesUserId, amount, view) : null;
    const args = { rank: e.rank, name: e.salesName };
    let ariaLabel: string;
    if (amount === null) ariaLabel = t(e.isMe ? "barLists.boardLabelMineMe" : "barLists.boardLabelMine", args);
    else if (e.isMe) ariaLabel = t(href ? "barLists.boardLabelMeOpen" : "barLists.boardLabelMe", { ...args, amount: formatVnd(amount) });
    else
      ariaLabel = t(href ? "barLists.boardLabelOpen" : "barLists.boardLabel", {
        ...args,
        amount: formatVnd(amount),
      });
    return {
      key: `${i}-${e.rank}`,
      label: t(e.isMe ? "barLists.boardRowMe" : "barLists.boardRow", args),
      value: amount ?? 0,
      valueText: amount === null ? "" : short(amount),
      highlight: e.isMe,
      href,
      ariaLabel,
      testId: `${testId}-row`,
    };
  });
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <BarList framed={false} items={items} caption={t(showAmounts ? "barLists.boardCaption" : "barLists.boardCaptionMine")} testId={`${testId}-chart`} />
      {notRanked ? (
        <p className="text-sm text-muted-foreground" data-testid={`${testId}-not-ranked`}>
          {t("leaderboard.notRanked")}
        </p>
      ) : null}
    </div>
  );
}

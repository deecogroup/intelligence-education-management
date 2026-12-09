import Link from "next/link";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/ui/empty-state";
import { conversionPercent } from "@/features/sales-dashboard/compute";
import type { KindFigures, LeaderboardEntry, SourceConversion, StageCount } from "@/features/sales-dashboard/types";
import { progressPercent } from "@/features/sales-targets/form";
import { formatVnd } from "@/lib/format/money";

// Shared pieces of the sales dashboard (issue #164). Server components; CSS bars, no chart library.

const group = (n: number) => n.toLocaleString("vi-VN");

export function ProgressBar({ percent, label }: { percent: number | null; label: string }) {
  const width = percent === null ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent === null ? undefined : Math.min(100, percent)}
      className="h-2 w-full overflow-hidden rounded-full bg-muted"
    >
      <div className="h-full rounded-full bg-primary" style={{ width: `${width}%` }} />
    </div>
  );
}

/** One figure against its target: the amount, the target, a bar and the percent. `format` shows the figure. */
export function ProgressCard({
  title,
  actual,
  target,
  format,
  testId,
  noTargetAction,
}: {
  title: string;
  actual: number;
  target: number | null;
  format: (n: number) => string;
  testId: string;
  noTargetAction?: React.ReactNode;
}) {
  const t = useTranslations("salesDashboard");
  const percent = progressPercent(actual, target);
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-4" data-testid={testId}>
      <div className="text-sm text-muted-foreground">{title}</div>
      <div className="text-2xl font-semibold break-words tabular-nums" data-testid={`${testId}-actual`}>
        {format(actual)}
      </div>
      <ProgressBar percent={percent} label={title} />
      <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm text-muted-foreground">
        <span data-testid={`${testId}-target`}>{target === null ? t("cards.noTarget") : t("cards.target", { value: format(target) })}</span>
        <span data-testid={`${testId}-progress`}>{percent === null ? t("cards.progressNone") : t("cards.progress", { percent })}</span>
      </div>
      {target === null ? noTargetAction : null}
    </div>
  );
}

export function KindTiles({ byKind, testId, title }: { byKind: KindFigures; testId: string; title?: string }) {
  const t = useTranslations("salesDashboard");
  return (
    <section aria-label={title ?? t("kinds.title")} className="grid grid-cols-2 gap-3" data-testid={testId}>
      {(["new", "renewal"] as const).map((k) => (
        <div key={k} className="min-w-0 rounded-lg border p-3" data-testid={`${testId}-${k}`}>
          <div className="text-sm text-muted-foreground">{t(`kinds.${k}`)}</div>
          <div className="text-lg font-semibold tabular-nums">{t("kinds.enrolments", { count: byKind[k].enrolments })}</div>
          <div className="text-sm break-words tabular-nums">{formatVnd(byKind[k].revenueVnd)}</div>
        </div>
      ))}
    </section>
  );
}

export function StageBars({ stages, unassigned, emptyTitle, testId }: { stages: StageCount[]; unassigned?: StageCount[]; emptyTitle: string; testId: string }) {
  const t = useTranslations("salesDashboard");
  const tl = useTranslations("leads");
  const all = stages.reduce((a, s) => a + s.count, 0);
  if (all === 0) return <EmptyState title={emptyTitle} className="py-6" />;
  const max = Math.max(1, ...stages.map((s) => s.count));
  const unassignedCount = (unassigned ?? []).reduce((a, s) => a + s.count, 0);
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <ul className="flex flex-col gap-2">
        {stages.map((s) => (
          <li key={s.stage} className="flex flex-col gap-1" data-testid={`${testId}-${s.stage}`}>
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span>{tl(`stages.${s.stage}`)}</span>
              <span className="font-medium tabular-nums">{group(s.count)}</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
              <div className="h-full rounded-full bg-primary" style={{ width: `${Math.round((s.count * 100) / max)}%` }} />
            </div>
          </li>
        ))}
      </ul>
      {unassignedCount > 0 ? (
        <p className="text-sm text-muted-foreground" data-testid={`${testId}-unassigned`}>
          {t("pipeline.unassigned")}: <span className="font-medium tabular-nums">{group(unassignedCount)}</span>
        </p>
      ) : null}
    </div>
  );
}

export function ConversionList({ rows, testId }: { rows: SourceConversion[]; testId: string }) {
  const t = useTranslations("salesDashboard");
  const tl = useTranslations("leads");
  if (rows.length === 0) return <EmptyState title={t("conversion.empty")} className="py-6" />;
  const label = (r: SourceConversion) => r.name ?? (r.systemKey ? tl(`sources.${r.systemKey}`) : t("conversion.unknownSource"));
  return (
    <ul className="flex flex-col divide-y rounded-lg border" data-testid={testId}>
      {rows.map((r) => {
        const percent = conversionPercent(r.enrolled, r.leads);
        return (
          <li key={r.leadSourceId ?? "none"} className="flex items-baseline justify-between gap-3 px-3 py-2 text-sm" data-testid={`${testId}-row`}>
            <span className="min-w-0 break-words">{label(r)}</span>
            <span className="shrink-0 font-medium tabular-nums">
              {percent === null ? t("conversion.rowNone", { enrolled: r.enrolled, leads: r.leads }) : t("conversion.row", { enrolled: r.enrolled, leads: r.leads, percent })}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The ranking. `showAmounts` is true for managers only; a sales caller's entries carry no amount anyway. */
export function Leaderboard({ entries, showAmounts, testId, notRanked, linkFor }: { entries: LeaderboardEntry[]; showAmounts: boolean; testId: string; notRanked?: boolean; linkFor?: (e: LeaderboardEntry) => string }) {
  const t = useTranslations("salesDashboard");
  if (entries.length === 0) return <EmptyState title={t("leaderboard.empty")} className="py-6" />;
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <ol className="flex flex-col divide-y rounded-lg border">
        {entries.map((e) => (
          <li
            key={e.salesUserId}
            className={`flex items-center justify-between gap-3 px-3 py-2 text-sm ${e.isMe ? "bg-primary/10 font-semibold" : ""}`}
            aria-current={e.isMe ? "true" : undefined}
            data-testid={`${testId}-row`}
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">{t("leaderboard.rank", { rank: e.rank })}</span>
              {linkFor ? (
                <Link href={linkFor(e)} className="min-w-0 break-words text-primary underline-offset-4 hover:underline">
                  {e.salesName}
                </Link>
              ) : (
                <span className="min-w-0 break-words">{e.salesName}</span>
              )}
              {e.isMe ? <span className="shrink-0 rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground">{t("leaderboard.you")}</span> : null}
            </span>
            {showAmounts && e.revenueVnd !== null ? <span className="shrink-0 tabular-nums">{formatVnd(e.revenueVnd)}</span> : null}
          </li>
        ))}
      </ol>
      {notRanked ? (
        <p className="text-sm text-muted-foreground" data-testid={`${testId}-not-ranked`}>
          {t("leaderboard.notRanked")}
        </p>
      ) : null}
    </div>
  );
}

import { useTranslations } from "next-intl";
import { conversionPercent } from "@/features/sales-dashboard/compute";
import type { MonthFigures } from "@/features/sales-dashboard/trend";
import type { LeaderboardEntry, SourceConversion, StageCount } from "@/features/sales-dashboard/types";
import { formatVnd } from "@/lib/format/money";
import { sourceName } from "./charts";

// The folded tables of the sales dashboard (issue #324, reports.md section 9): the text alternative of the charts,
// with every figure in full (to the đồng) and nothing the charts leave out.
const CELL = "px-3 py-2 text-left align-top tabular-nums";

function DataTable({ caption, head, children, testId }: { caption: string; head: string[]; children: React.ReactNode; testId: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border" data-testid={testId}>
      <table className="w-full text-sm">
        <caption className="px-3 py-2 text-left font-semibold">{caption}</caption>
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className={`${CELL} font-medium`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">{children}</tbody>
      </table>
    </div>
  );
}

export function MonthlyTable({ figures, currentMonth, tid }: { figures: MonthFigures[]; currentMonth: string; tid: string }) {
  const t = useTranslations("salesDashboard");
  const dash = t("team.notSet");
  return (
    <DataTable
      caption={t("table.monthly")}
      head={[t("table.month"), t("trend.series.revenue"), t("trend.series.revenueTarget"), t("trend.series.enrolments"), t("trend.series.enrolmentTarget"), t("team.columns.new"), t("team.columns.renewal"), t("table.commission")]}
      testId={`sd-table-monthly-${tid}`}
    >
      {figures.map((f) => (
        <tr key={f.month} data-testid={`sd-table-month-${f.month}-${tid}`}>
          <th scope="row" className={`${CELL} font-normal`}>
            {t("monthOption", {
              month: f.month.slice(5),
              year: f.month.slice(0, 4),
            })}
            {f.month === currentMonth ? <span className="block text-xs text-muted-foreground">{t("charts.currentMonthOpen")}</span> : null}
          </th>
          <td className={CELL}>{formatVnd(f.revenueVnd)}</td>
          <td className={CELL}>{f.revenueTargetVnd === null ? dash : formatVnd(f.revenueTargetVnd)}</td>
          <td className={CELL}>{t("charts.enrolmentCount", { count: f.enrolments })}</td>
          <td className={CELL}>{f.enrolmentTarget === null ? dash : t("charts.enrolmentCount", { count: f.enrolmentTarget })}</td>
          <td className={CELL}>{t("charts.enrolmentCount", { count: f.newEnrolments })}</td>
          <td className={CELL}>{t("charts.enrolmentCount", { count: f.renewalEnrolments })}</td>
          <td className={CELL}>{formatVnd(f.commissionVnd)}</td>
        </tr>
      ))}
    </DataTable>
  );
}

export function StageTable({ stages, tid }: { stages: StageCount[]; tid: string }) {
  const t = useTranslations("salesDashboard");
  const tl = useTranslations("leads");
  const all = stages.reduce((a, s) => a + s.count, 0);
  return (
    <DataTable caption={t("table.stages")} head={[t("table.stage"), t("table.count"), t("table.share")]} testId={`sd-table-stages-${tid}`}>
      {stages.map((s) => (
        <tr key={s.stage}>
          <th scope="row" className={`${CELL} font-normal`}>
            {tl(`stages.${s.stage}`)}
          </th>
          <td className={CELL}>{s.count}</td>
          <td className={CELL}>{all > 0 ? `${Math.round((s.count * 100) / all)}%` : t("team.notSet")}</td>
        </tr>
      ))}
    </DataTable>
  );
}

export function SourceTable({ rows, tid }: { rows: SourceConversion[]; tid: string }) {
  const t = useTranslations("salesDashboard");
  const tl = useTranslations("leads");
  return (
    <DataTable caption={t("table.sources")} head={[t("table.source"), t("table.leads"), t("table.enrolled"), t("table.conversion")]} testId={`sd-table-sources-${tid}`}>
      {rows.map((r) => {
        const p = conversionPercent(r.enrolled, r.leads);
        return (
          <tr key={r.leadSourceId ?? "none"}>
            <th scope="row" className={`${CELL} font-normal`}>
              {sourceName(r, (k) => tl(k as "sources.walk_in"), t("conversion.unknownSource"))}
            </th>
            <td className={CELL}>{r.leads}</td>
            <td className={CELL}>{r.enrolled}</td>
            <td className={CELL}>{p === null ? t("team.notSet") : `${p}%`}</td>
          </tr>
        );
      })}
    </DataTable>
  );
}

/** Rank and name; the amount column exists only for managers (a sales caller's entries carry none). */
export function BoardTable({ entries, showAmounts, tid }: { entries: LeaderboardEntry[]; showAmounts: boolean; tid: string }) {
  const t = useTranslations("salesDashboard");
  return (
    <DataTable caption={t("table.board")} head={[t("table.rank"), t("table.person"), ...(showAmounts ? [t("table.amount")] : [])]} testId={`sd-table-board-${tid}`}>
      {entries.map((e, i) => (
        <tr key={`${i}-${e.rank}`}>
          <td className={CELL}>{e.rank}</td>
          <th scope="row" className={`${CELL} font-normal`}>
            {e.salesName}
            {e.isMe ? ` (${t("leaderboard.you")})` : ""}
          </th>
          {showAmounts ? <td className={CELL}>{e.revenueVnd === null ? t("team.notSet") : formatVnd(e.revenueVnd)}</td> : null}
        </tr>
      ))}
    </DataTable>
  );
}

export function BranchTable({
  branches,
}: {
  branches: {
    id: string;
    name: string;
    revenueVnd: number;
    revenueTargetVnd: number | null;
  }[];
}) {
  const t = useTranslations("salesDashboard");
  return (
    <DataTable caption={t("compare.tableCaption")} head={[t("compare.branch"), t("trend.series.revenue"), t("trend.series.revenueTarget")]} testId="sd-table-branches">
      {branches.map((b) => (
        <tr key={b.id}>
          <th scope="row" className={`${CELL} font-normal`}>
            {b.name}
          </th>
          <td className={CELL}>{formatVnd(b.revenueVnd)}</td>
          <td className={CELL}>{b.revenueTargetVnd === null ? t("team.notSet") : formatVnd(b.revenueTargetVnd)}</td>
        </tr>
      ))}
    </DataTable>
  );
}

/** The folded block: `<details>` stays in the page (not loaded on demand) and is reachable by keyboard. */
export function Folded({ id, testId, children }: { id: string; testId: string; children: React.ReactNode }) {
  const t = useTranslations("salesDashboard");
  return (
    <details id={id} className="group scroll-mt-4" data-testid={testId}>
      <summary className="inline-flex min-h-touch cursor-pointer items-center rounded-md border px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-10">
        {t("charts.showTable")}
      </summary>
      <div className="mt-4 flex flex-col gap-6">{children}</div>
    </details>
  );
}

import Link from "next/link";
import { useTranslations } from "next-intl";
import { SeriesSwatch } from "@/components/charts/series-swatch";
import { cn } from "@/lib/utils";
import type { FigureKind } from "@/features/student-reports/model";
import { studentReportQuery } from "@/features/student-reports/params";
import { STUDENT_REPORT_SERIES, toggleHidden } from "@/features/student-reports/series";

// Legend shared by the trend and branch charts (issue #300). Each item is a link to this report with
// the series toggled in `hide=`; no client JavaScript. The last visible series is not a link.
export function SeriesLegend({ hidden, branchId, from, to }: { hidden: readonly FigureKind[]; branchId: string | null; from: string; to: string }) {
  const t = useTranslations("studentReport");
  return (
    <div className="flex flex-col gap-1">
      <ul aria-label={t("charts.legendLabel")} className="flex flex-wrap gap-2" data-testid="student-report-legend">
        {STUDENT_REPORT_SERIES.map((s) => {
          const isHidden = hidden.includes(s.kind);
          const next = toggleHidden(hidden, s.kind);
          const series = t(`totals.${s.kind}`);
          const content = (
            <>
              <SeriesSwatch color={s.color} pattern={s.pattern} outline={isHidden} />
              <span className={cn("text-sm", isHidden && "text-muted-foreground line-through")}>{series}</span>
            </>
          );
          const common = { "data-testid": `student-report-legend-${s.kind}`, "data-state": isHidden ? "hidden" : "shown" } as const;
          const cls = "inline-flex min-h-touch items-center gap-2 rounded-md border px-3 lg:min-h-8";
          return (
            <li key={s.kind}>
              {next ? (
                <Link
                  href={`/staff/reports/students${studentReportQuery({ branchId, from, to, hide: next })}`}
                  aria-label={t(isHidden ? "charts.showSeries" : "charts.hideSeries", { series })}
                  className={cn(cls, "hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none")}
                  {...common}
                >
                  {content}
                </Link>
              ) : (
                <span className={cls} {...common}>
                  {content}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted-foreground">{t("charts.legendHint")}</p>
    </div>
  );
}

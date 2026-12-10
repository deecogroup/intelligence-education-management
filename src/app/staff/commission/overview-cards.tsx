import Link from "next/link";
import { useTranslations } from "next-intl";
import { periodChange } from "@/components/charts/figures";
import { ProvisionalSwatch } from "@/components/charts/series-swatch";
import type { CommissionSummary } from "@/features/commission/service";
import { statementsHref, type MonthFigures, type OwnMonthFigures } from "@/features/commission/trend";
import { formatVnd } from "@/lib/format/money";
import { FigureCard, useShortVnd } from "./overview-parts";

// The figure cards of the commission overview (issue #325, docs/specs/reports.md section 1). The month's amounts come
// from the summary (the figures of #152, equal to the team table to the dong); the previous month from the trend read.

const num = (n: number) => n.toLocaleString("vi-VN");

/** Owner, accountant, branch manager: total commission with its approved, draft and not-yet-filed parts, base revenue, lines, tier bonuses, pending items. */
export function TeamCards({ summary, figures, branchId, monthText }: { summary: CommissionSummary; figures: MonthFigures[]; branchId: string | null; monthText: string }) {
  const t = useTranslations("commission");
  const short = useShortVnd();
  const cur = figures[figures.length - 1];
  const prev = figures[figures.length - 2];
  const lineCount = summary.rows.reduce((n, r) => n + r.lineCount, 0);
  const statements = statementsHref({ month: summary.month, branchId });
  const part = (key: "approvedLine" | "draftLine" | "unfiledLine", amount: number, href: string | null) => (
    <li key={key} className="text-xs" data-testid={`cm-card-total-${key}`}>
      {href ? (
        <Link href={href} className="inline-flex min-h-touch items-center underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-0">
          {t(`overview.${key}`, { amount: formatVnd(amount) })}
        </Link>
      ) : (
        t(`overview.${key}`, { amount: formatVnd(amount) })
      )}
    </li>
  );
  const provisional = cur.draftVnd !== 0 || cur.unfiledVnd !== 0;
  return (
    <section aria-label={t("overview.label")} data-testid="commission-totals" className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">{t("overview.label")}</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="col-span-2 min-w-0 lg:col-span-1">
          <FigureCard
            title={t("totals.amount", { month: monthText })}
            value={formatVnd(summary.totals.amountVnd)}
            valueTestId="commission-total-amount"
            change={periodChange(summary.totals.amountVnd, prev?.totalVnd ?? 0)}
            changeShort={short}
            changeFull={formatVnd}
            testId="cm-card-total"
            large
            details={
              <ul className="flex flex-col gap-0.5">
                {part("approvedLine", cur.approvedVnd, cur.approvedVnd > 0 ? statements : null)}
                {cur.draftVnd !== 0 ? part("draftLine", cur.draftVnd, cur.draftVnd > 0 ? statements : null) : null}
                {cur.unfiledVnd !== 0 ? part("unfiledLine", cur.unfiledVnd, null) : null}
              </ul>
            }
          />
        </div>
        <FigureCard
          title={t("totals.base")}
          value={formatVnd(summary.totals.baseVnd)}
          valueTestId="commission-total-base"
          change={periodChange(summary.totals.baseVnd, prev?.baseVnd ?? 0)}
          changeShort={short}
          changeFull={formatVnd}
          testId="cm-card-base"
        />
        <FigureCard
          title={t("totals.lines")}
          value={t("charts.lineCount", { count: lineCount })}
          valueTestId="commission-total-lines"
          change={periodChange(lineCount, prev?.lineCount ?? 0)}
          changeShort={num}
          changeFull={(n) => t("charts.lineCount", { count: n })}
          testId="cm-card-lines"
        />
        <FigureCard
          title={t("overview.tier")}
          value={formatVnd(cur.tierApprovedVnd)}
          valueTestId="cm-card-tier-value"
          change={periodChange(cur.tierApprovedVnd, prev?.tierApprovedVnd ?? 0)}
          changeShort={short}
          changeFull={formatVnd}
          href={cur.tierApprovedVnd > 0 ? statements : null}
          testId="cm-card-tier"
          details={cur.tierDraftVnd !== 0 ? <div className="text-xs">{t("overview.draftLine", { amount: formatVnd(cur.tierDraftVnd) })}</div> : undefined}
        />
        <FigureCard title={t("overview.pending")} value={t("charts.itemCount", { count: summary.pendingCount })} valueTestId="cm-card-pending-value" testId="cm-card-pending" />
      </div>
      {provisional ? (
        <p className="text-xs text-muted-foreground" data-testid="cm-provisional-note">
          {t("overview.provisionalNote")}
        </p>
      ) : null}
    </section>
  );
}

/** A salesperson's own figures: this month's running total and base revenue with the change against last month. Nothing of a draft statement. */
export function OwnCards({ summary, figures, monthText, currentMonth }: { summary: CommissionSummary; figures: OwnMonthFigures[]; monthText: string; currentMonth: string }) {
  const t = useTranslations("commission");
  const short = useShortVnd();
  const prev = figures[figures.length - 2];
  const open = summary.month === currentMonth;
  return (
    <section aria-label={t("totals.label")} data-testid="commission-totals">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FigureCard
          title={t("totals.amount", { month: monthText })}
          value={formatVnd(summary.totals.amountVnd)}
          valueTestId="commission-total-amount"
          change={prev ? periodChange(summary.totals.amountVnd, prev.runningVnd) : undefined}
          changeShort={short}
          changeFull={formatVnd}
          testId="cm-card-total"
          large
          details={
            <>
              {prev ? (
                <div className="text-xs text-muted-foreground" data-testid="cm-card-previous">
                  {t("mine.previousLine", { month: prev.month.slice(5), year: prev.month.slice(0, 4), amount: formatVnd(prev.runningVnd) })}
                </div>
              ) : null}
              {open ? (
                <div className="inline-flex items-center gap-2 text-xs" data-testid="cm-card-provisional">
                  <ProvisionalSwatch />
                  <span>
                    {t("charts.provisional")}. {t("mine.provisionalNote")}
                  </span>
                </div>
              ) : null}
            </>
          }
        />
        <FigureCard
          title={t("totals.base")}
          value={formatVnd(summary.totals.baseVnd)}
          valueTestId="commission-total-base"
          change={prev ? periodChange(summary.totals.baseVnd, prev.baseVnd) : undefined}
          changeShort={short}
          changeFull={formatVnd}
          testId="cm-card-base"
        />
      </div>
    </section>
  );
}

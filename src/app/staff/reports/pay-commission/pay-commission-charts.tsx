import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { GroupedBars, SeriesSwatch, type ChartGroup, type ChartSeries } from "@/components/charts/grouped-bars";
import { type AmountPair, branchPairs, commissionPair, compactVnd, monthlyPairs, payPair } from "@/features/finance-reports/pay-commission-chart";
import type { PayCommissionReport } from "@/features/finance-reports/pay-commission-service";
import { formatVnd } from "@/lib/format/money";
import { CommissionTable, PayTable } from "./pay-commission-tables";

// Reports > Finance > Pay and commission, chart-first (issue #170, ADR 0014): per section KPI tiles
// for the range, a monthly chart (approved next to "Tạm tính", never stacked or added), with several
// branches a comparison chart, then the data tables folded away as the text alternative. Server
// components, no client state. Approved = solid colour; Tạm tính = neutral colour with stripes.
const APPROVED = { color: "chart-1", pattern: "solid" } as const;
const PROVISIONAL = { color: "chart-neutral", pattern: "diagonal" } as const;
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

type Kpi = { key: string; label: string; value: ReactNode; swatch?: typeof APPROVED | typeof PROVISIONAL; testId: string; warn?: boolean };

function Kpis({ items, label }: { items: Kpi[]; label: string }) {
  return (
    <dl aria-label={label} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      {items.map((k) => (
        <div key={k.key} className={`min-w-0 rounded-lg border p-3 ${k.warn ? "border-warning/40 bg-warning/10" : ""}`}>
          <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {k.swatch ? <SeriesSwatch color={k.swatch.color} pattern={k.swatch.pattern} /> : null}
            {k.label}
          </dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums break-words lg:text-2xl" data-testid={k.testId}>
            {k.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Legend({ series, label }: { series: ChartSeries[]; label: string }) {
  return (
    <ul aria-label={label} className="flex flex-wrap gap-2" data-testid="pc-legend">
      {series.map((s) => (
        <li key={s.key} className="inline-flex min-h-8 items-center gap-2 rounded-md border px-3 text-sm">
          <SeriesSwatch color={s.color} pattern={s.pattern} />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

type Props = { report: PayCommissionReport; showBranch: boolean };

function Block({
  id,
  title,
  intro,
  kpis,
  pairs,
  branches,
  provisionalLabel,
  warning,
  tables,
}: {
  id: "pay" | "commission";
  title: string;
  intro: string;
  kpis: Kpi[];
  pairs: { months: AmountPair[]; branches: AmountPair[] | null };
  branches: { id: string; name: string }[];
  provisionalLabel: string;
  warning?: ReactNode;
  tables: ReactNode;
}) {
  const t = useTranslations("payCommissionReport");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const approvedLabel = t("charts.approved");
  const series: ChartSeries[] = [
    { key: "approved", label: approvedLabel, shortLabel: approvedLabel, ...APPROVED },
    { key: "provisional", label: provisionalLabel, shortLabel: t("provisional"), ...PROVISIONAL },
  ];
  const short = (n: number) => {
    const c = compactVnd(n);
    return t(`charts.compact.${c.unit}`, { value: number.format(c.value) });
  };
  const groupOf = (p: AmountPair, label: string, shortLabel: string | undefined, scope: string, testPrefix: string): ChartGroup => ({
    key: p.key,
    label,
    shortLabel,
    cells: [
      { seriesKey: "approved", value: p.approvedVnd, label: approvedLabel },
      { seriesKey: "provisional", value: p.provisionalVnd, label: provisionalLabel },
    ].map((c) => ({
      seriesKey: c.seriesKey,
      value: c.value,
      valueText: short(c.value),
      href: null,
      ariaLabel: t("charts.cellLabel", { series: c.label, scope, amount: formatVnd(c.value) }),
      testId: `${testPrefix}-${c.seriesKey}-${p.key}`,
    })),
  });
  const monthGroups = pairs.months.map((p) => groupOf(p, monthText(p.key), t("charts.monthTiny", { month: Number(p.key.slice(5)), year: p.key.slice(2, 4) }), monthText(p.key), `pc-bar-${id}`));
  const names = new Map(branches.map((b) => [b.id, b.name]));
  const branchGroups = (pairs.branches ?? []).map((p) => groupOf(p, names.get(p.key) ?? "", undefined, names.get(p.key) ?? "", `pc-bar-${id}-branch`));
  const hasAny = pairs.months.some((p) => p.approvedVnd > 0 || p.provisionalVnd > 0);
  return (
    <section aria-labelledby={`pc-${id}-title`} className="flex flex-col gap-3" data-testid={`pc-section-${id}`}>
      <h2 id={`pc-${id}-title`} className="text-lg font-semibold">
        {title}
      </h2>
      <p className="text-sm text-muted-foreground">{intro}</p>
      <Kpis items={kpis} label={t("charts.kpiLabel", { section: title })} />
      {warning}
      {hasAny ? (
        <>
          <Legend series={series} label={t("charts.legendLabel")} />
          <GroupedBars series={series} groups={monthGroups} layout="columns-from-lg" caption={t("charts.monthlyCaption", { section: title })} testId={`pc-chart-${id}`} />
          {branchGroups.length > 1 ? <GroupedBars series={series} groups={branchGroups} layout="rows" caption={t("charts.branchesCaption", { section: title })} testId={`pc-chart-${id}-branches`} /> : null}
        </>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid={`pc-chart-${id}-empty`}>
          {t("charts.noFigures")}
        </p>
      )}
      <details className="group" data-testid={`pc-data-${id}`}>
        <summary className="inline-flex min-h-touch cursor-pointer items-center rounded-md border px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-10">
          {t("charts.showTable")}
        </summary>
        <div className="mt-4">{tables}</div>
      </details>
    </section>
  );
}

export function PayCharts({ report, showBranch }: Props) {
  const t = useTranslations("payCommissionReport");
  const pay = report.pay;
  const unpriced = pay.total.unpricedLineCount;
  const kpis: Kpi[] = [
    { key: "approved", label: t("charts.approvedTotal"), value: formatVnd(pay.total.approvedVnd), swatch: APPROVED, testId: "pc-kpi-pay-approved" },
    { key: "provisional", label: t("charts.provisionalTotal"), value: formatVnd(pay.total.draftVnd), swatch: PROVISIONAL, testId: "pc-kpi-pay-provisional" },
  ];
  if (unpriced > 0) kpis.push({ key: "unpriced", label: t("columns.unpricedLines"), value: t("unpriced", { count: unpriced }), testId: "pc-kpi-pay-unpriced", warn: true });
  return (
    <Block
      id="pay"
      title={t("pay.title")}
      intro={t("pay.intro")}
      kpis={kpis}
      pairs={{ months: monthlyPairs(report.months, pay, payPair), branches: showBranch ? branchPairs(report.branches, pay, payPair) : null }}
      branches={report.branches}
      provisionalLabel={t("charts.provisionalPay")}
      tables={<PayTable months={report.months} branches={report.branches} pay={pay} />}
    />
  );
}

export function CommissionCharts({ report, showBranch }: Props) {
  const t = useTranslations("payCommissionReport");
  const commission = report.commission;
  if (commission === null) return null;
  const kpis: Kpi[] = [
    { key: "approved", label: t("charts.approvedTotal"), value: formatVnd(commission.total.approvedVnd), swatch: APPROVED, testId: "pc-kpi-commission-approved" },
    { key: "provisional", label: t("charts.provisionalTotal"), value: formatVnd(commission.total.provisionalVnd), swatch: PROVISIONAL, testId: "pc-kpi-commission-provisional" },
  ];
  return (
    <Block
      id="commission"
      title={t("commission.title")}
      intro={t("commission.intro")}
      kpis={kpis}
      pairs={{ months: monthlyPairs(report.months, commission, commissionPair), branches: showBranch ? branchPairs(report.branches, commission, commissionPair) : null }}
      branches={report.branches}
      provisionalLabel={t("charts.provisionalCommission")}
      tables={<CommissionTable months={report.months} branches={report.branches} commission={commission} />}
    />
  );
}

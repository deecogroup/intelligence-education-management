import type { ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel, PanelGrid } from "@/components/charts/dashboard-panel";
import { compactVnd } from "@/components/charts/figures";
import { deltaTone, KpiRow, KpiTile, type KpiDelta } from "@/components/charts/kpi-tile";
import { TrendLine, type TrendLineGroup, type TrendLineSeries } from "@/components/charts/trend-line";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { branchRanking, drawn, COSTS_PAGE, COSTS_SERIES, COSTS_TREND_CHARTS, costsIsEmpty, costsSpark, costsTrendGroups, marginChange, marginFigures, previousMonth, shareOfRevenue, type CostsExtras, type CostsSeriesKey, type MarginChange } from "@/features/owner-overview/margin-chart";
import type { MarginFigures, OwnerMarginOverview } from "@/features/owner-overview/margin-model";
import { overviewQuery } from "@/features/owner-overview/params";
import { formatVnd } from "@/lib/format/money";
import { cn } from "@/lib/utils";

// Owner > Business performance > Costs and margin (issue #159, ADR 0024) in the report dashboard pattern
// (docs/design/report-dashboards.md), as approved in the demo (/design/159/): five tiles (the margin first and larger in meaning, then
// revenue, pay, commission, message costs) with the change against last month and a sparkline; the "Tạm tính" notice; two trend panels
// (revenue and margin; pay and commission); branch ranking (only when the request covers more than one branch); margin by course with
// the one extra line "Chưa tách theo khóa học"; the reference figures that are never deducted; the notes; the numbers folded away.
// The month still open is provisional: hollow points, the word, the amount not yet deducted. A negative margin carries the word "Âm" and a
// real minus sign; charts start at zero, so it is drawn as 0 and its real value is in the printed text and the accessible names.
// No "profit", no "total costs". Synchronous server components, no client state.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const MINUS = "−";

type Props = {
  overview: OwnerMarginOverview;
  /** Counts printed under the message tile and the reference figures (chosen month and branches). */
  extras: CostsExtras;
  /** Printed in the sum under the course bars and the course table: "tất cả chi nhánh" or the branch name. */
  scopeName: string;
  view: { branchId: string | null; month: string };
};

export function CostsView(props: Props) {
  const t = useTranslations("ownerOverview.costs");
  if (costsIsEmpty(props.overview)) {
    const prev = previousMonth(props.overview.month);
    return (
      <EmptyState
        title={t("empty.title")}
        description={t("empty.description")}
        action={
          <Link href={`${COSTS_PAGE}${overviewQuery({ branchId: props.view.branchId, month: prev })}`} className="inline-flex min-h-touch items-center text-sm font-medium text-primary-text underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8" data-testid="costs-empty-action">
            {t("empty.action", { month: Number(prev.slice(5)), year: prev.slice(0, 4) })}
          </Link>
        }
      />
    );
  }
  return <CostsCharts {...props} />;
}

function CostsCharts({ overview, extras, scopeName, view }: Props) {
  const t = useTranslations("ownerOverview.costs");
  const r = useTranslations("reportDashboard");
  const current = overview.currentMonth;
  const open = overview.month === current;
  const scopeBranch = view.branchId;
  const here = marginFigures(overview, overview.month, scopeBranch) ?? overview.months[overview.months.length - 1].total;
  const prevFig = marginFigures(overview, previousMonth(overview.month), scopeBranch);
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const short = (n: number) => {
    const c = compactVnd(n);
    return (n < 0 ? MINUS : "") + t(`compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  const signed = (n: number) => (n < 0 ? `${MINUS}${formatVnd(-n)}` : formatVnd(n));
  const sparkLabel = (v: number[]) => r("sparkSummary", { count: v.length, from: short(v[0]), to: short(v[v.length - 1]) });

  // The change chip against the previous month: a percentage of a positive month, "Tháng trước: 0", or a signed amount when that month was negative.
  const chip = (c: MarginChange, moreIsBetter: boolean): KpiDelta => {
    switch (c.kind) {
      case "flat":
        return { direction: "flat", text: t("delta.percent", { sign: "", percent: 0 }), srText: t("delta.srFlat"), tone: "neutral" };
      case "previousZero":
        return { direction: "previousZero", text: t("delta.previousZero"), srText: t("delta.srPreviousZero"), tone: "neutral" };
      case "percent":
        return {
          direction: c.direction,
          text: t("delta.percent", { sign: c.direction === "up" ? "+" : MINUS, percent: number.format(c.percent) }),
          srText: t(c.direction === "up" ? "delta.srUp" : "delta.srDown", { amount: formatVnd(c.change), percent: number.format(c.percent) }),
          tone: moreIsBetter ? deltaTone(c.direction, moreIsBetter) : "neutral",
        };
      case "amount":
        return {
          direction: c.direction,
          text: t("delta.amount", { sign: c.direction === "up" ? "+" : MINUS, amount: short(c.change) }),
          srText: t(c.direction === "up" ? "delta.srUpAmount" : "delta.srDownAmount", { amount: formatVnd(c.change) }),
          tone: moreIsBetter ? deltaTone(c.direction, moreIsBetter) : "neutral",
        };
    }
  };

  const pending = here.pendingPayVnd + here.pendingCommissionVnd;
  // Provisional marks come from the state (reasons), never from the amount: a draft with a net deduction, or lines with no rate yet, is provisional too.
  const payProvisional = here.reasons.includes("pay_draft") || here.reasons.includes("pay_missing");
  const commissionProvisional = here.reasons.includes("commission_draft") || here.reasons.includes("commission_unfiled");
  const neg = <span className="rounded-sm border border-foreground px-1.5 text-xs font-medium text-foreground">{t("negative")}</span>;
  const costNote = (vnd: number, provisional: boolean, missing = false): ReactNode =>
    vnd !== 0 ? (
      <strong className="font-semibold text-foreground">{t("notDeducted", { amount: short(vnd) })}</strong>
    ) : provisional && missing ? (
      <strong className="font-semibold text-foreground">{t("provNotice.payMissingNote")}</strong>
    ) : undefined;

  type TileDef = { key: "margin" | "revenue" | "pay" | "commission" | "messages"; value: number; prev: number | undefined; spark: (f: MarginFigures) => number; moreIsBetter: boolean; provisional: boolean; note?: ReactNode };
  const share = shareOfRevenue(here.marginVnd, here.earnedVnd);
  const tiles: TileDef[] = [
    {
      key: "margin",
      value: here.marginVnd,
      prev: prevFig?.marginVnd,
      spark: (f) => f.marginVnd,
      moreIsBetter: true,
      provisional: here.provisional,
      note: (
        <span className="flex flex-col gap-0.5">
          {here.marginVnd < 0 ? neg : null}
          {share !== null && here.marginVnd !== 0 ? <span>{t("ofRevenue", { percent: `${share < 0 ? MINUS : ""}${Math.abs(share)}` })}</span> : null}
          {here.provisional && pending !== 0 ? costNote(pending, true) : null}
          <span>{t("excludes")}</span>
        </span>
      ),
    },
    { key: "revenue", value: here.earnedVnd, prev: prevFig?.earnedVnd, spark: (f) => f.earnedVnd, moreIsBetter: true, provisional: false, note: open ? t("monthOpen") : undefined },
    { key: "pay", value: here.payVnd, prev: prevFig?.payVnd, spark: (f) => f.payVnd, moreIsBetter: false, provisional: payProvisional, note: costNote(here.pendingPayVnd, payProvisional, here.reasons.includes("pay_missing")) },
    { key: "commission", value: here.commissionVnd, prev: prevFig?.commissionVnd, spark: (f) => f.commissionVnd, moreIsBetter: false, provisional: commissionProvisional, note: costNote(here.pendingCommissionVnd, commissionProvisional) },
    {
      key: "messages",
      value: here.messageVnd,
      prev: prevFig?.messageVnd,
      spark: (f) => f.messageVnd,
      moreIsBetter: false,
      provisional: false,
      note: (
        <span className="flex flex-col gap-0.5">
          <span>{t("messageCount", { count: extras.messageCount })}</span>
          {here.zeroCostMessageCount > 0 ? (
            <a href="#costs-notes" className="text-primary-text underline-offset-4 hover:underline">
              {t("panels.notes.messages", { count: here.zeroCostMessageCount })}
            </a>
          ) : null}
        </span>
      ),
    },
  ];
  const tile = (d: TileDef) => {
    const spark = costsSpark(overview, d.spark, scopeBranch);
    const delta = !open && d.prev !== undefined ? chip(marginChange(d.value, d.prev), d.moreIsBetter) : undefined;
    return (
      <div key={d.key} className={cn("flex flex-col *:flex-1", d.key === "margin" && "col-span-2 lg:col-span-4 xl:col-span-1")}>
        <KpiTile
          testId={`costs-kpi-${d.key}`}
          label={t(`tiles.${d.key}`)}
          value={short(d.value)}
          valueFull={t("tileName", { long: t(`tiles.${d.key}`), amount: signed(d.value) })}
          delta={delta}
          note={d.note}
          spark={spark.length >= 2 ? spark : undefined}
          sparkLabel={spark.length >= 2 ? sparkLabel(spark) : undefined}
          provisionalLabel={d.provisional ? t("provisional") : undefined}
        />
      </div>
    );
  };

  // The provisional notice: what the margin has not deducted yet (drafts and commission on no statement), or why the month is provisional.
  const notice = (() => {
    if (!here.provisional) return null;
    const parts = [
      here.pendingPayVnd !== 0 ? t("provNotice.pay", { amount: short(here.pendingPayVnd) }) : here.reasons.includes("pay_draft") ? t("provNotice.payNoAmount") : "",
      here.pendingCommissionVnd !== 0 ? t("provNotice.commission", { amount: short(here.pendingCommissionVnd) }) : commissionProvisional ? t("provNotice.commissionNoAmount") : "",
      here.reasons.includes("pay_missing") ? t("provNotice.payMissing") : "",
    ].filter(Boolean);
    const body =
      pending !== 0
        ? t("provNotice.body", { amount: short(pending), parts: parts.join("; ") })
        : t("provNotice.bodyNone", { reasons: [here.reasons.includes("month_open") ? t("provNotice.monthOpen") : "", ...parts].filter(Boolean).join("; ") });
    return (
      <p role="note" className="rounded-lg border border-dashed border-foreground bg-card p-3 text-sm" data-testid="costs-provisional-note">
        <strong>{t("provNotice.title")}</strong> {body}
      </p>
    );
  })();

  // Trend panels: the open month is provisional (hollow point, word under it); a negative margin is drawn at 0.
  const trend = (chart: keyof typeof COSTS_TREND_CHARTS, id: string) => {
    const keys: readonly CostsSeriesKey[] = COSTS_TREND_CHARTS[chart];
    const series: TrendLineSeries[] = keys.map((k, i) => ({ key: k, label: t(`series.${k}`), color: COSTS_SERIES[k].color, line: COSTS_SERIES[k].line, marker: COSTS_SERIES[k].marker, area: i === 0 }));
    const groups: TrendLineGroup[] = costsTrendGroups(overview, keys).map((g) => {
      const isOpen = g.key === current;
      const label = monthText(g.key);
      const prov = g.provisional ? `. ${t("provisional")}` : "";
      return {
        key: g.key,
        shortLabel: t("monthTiny", { month: Number(g.key.slice(5)) }),
        current: g.key === overview.month,
        note: isOpen ? t("monthOpen") : undefined,
        href: `${COSTS_PAGE}${overviewQuery({ branchId: view.branchId, month: g.key === current ? null : g.key })}`,
        ariaLabel: `${label}: ${keys.map((k) => t("pointLabel", { series: t(`series.${k}`), amount: `${signed(g.real[k])}${k === "margin" && g.real[k] < 0 ? ` (${t("negativeWord")})` : ""}` })).join("; ")}${prov}`,
        testId: `costs-${id}-${g.key}`,
        points: keys.map((k) => ({ seriesKey: k, value: g.values[k], valueText: short(g.real[k]), provisional: g.provisional })),
      };
    });
    return { series, groups };
  };
  const main = trend("main", "trend");
  const costs = trend("costs", "costtrend");
  const costsDrawnEmpty = costs.groups.every((g) => g.points.every((p) => p.value === 0));

  // Branch ranking (only when the request covers more than one branch): value bar is the size of the margin; a negative margin carries its word.
  const ranking = branchRanking(overview);
  const barItems = (rows: { key: string; name: string; marginVnd: number; earnedVnd: number; pendingVnd: number; provisional: boolean; only?: boolean }[]): BarListItem[] =>
    rows.map((row) => {
      const pct = shareOfRevenue(row.marginVnd, row.earnedVnd);
      const pctText = pct === null ? null : `${pct < 0 ? MINUS : ""}${Math.abs(pct)}`;
      const valueText = pctText === null ? signed(row.marginVnd) : t("bars.ofRevenue", { amount: short(row.marginVnd), percent: pctText });
      const aria = `${t("bars.label", { name: row.name, amount: signed(row.marginVnd) })}${pct === null ? "" : t("bars.ariaShare", { percent: pctText as string })}${row.earnedVnd > 0 ? t("bars.ariaRevenue", { amount: formatVnd(row.earnedVnd) }) : ""}${row.marginVnd < 0 ? t("bars.ariaNegative") : ""}${row.provisional && row.pendingVnd !== 0 ? t("bars.ariaProvisional", { amount: signed(row.pendingVnd) }) : row.provisional ? `. ${t("provisional")}` : ""}.`;
      const labelWords = [row.name, row.only ? t("panels.courses.notSplitOnly") : "", row.marginVnd < 0 ? t("negative") : "", row.provisional ? t("provisional") : ""].filter(Boolean);
      return {
        key: row.key,
        label: labelWords.join(" · "),
        value: drawn(row.marginVnd),
        valueText,
        pattern: row.provisional ? "light" : undefined,
        note: row.provisional && row.pendingVnd !== 0 ? t("notDeducted", { amount: short(row.pendingVnd) }) : undefined,
        href: null,
        ariaLabel: aria,
        testId: `costs-bar-${row.key}`,
      };
    });
  const branchItems = barItems(ranking.map((b) => ({ key: `branch-${b.id}`, name: b.name, marginVnd: b.figures.marginVnd, earnedVnd: b.figures.earnedVnd, pendingVnd: b.figures.pendingPayVnd + b.figures.pendingCommissionVnd, provisional: b.figures.provisional })));
  const courseItems = barItems(
    overview.courses.map((c) => ({
      key: `course-${c.courseId ?? "none"}`,
      name: c.courseId === null ? t("panels.courses.notSplit") : (c.courseName ?? "—"),
      marginVnd: c.marginVnd,
      earnedVnd: c.earnedVnd,
      pendingVnd: c.pendingVnd,
      provisional: c.provisional,
      only: c.courseId === null && c.earnedVnd === 0,
    })),
  );
  const courseSum = overview.courses.reduce((n, c) => n + c.marginVnd, 0);
  const month = { month: Number(overview.month.slice(5)), year: overview.month.slice(0, 4) };

  const notes: { key: string; title: string; body: string }[] = [];
  if (here.zeroCostMessageCount > 0) notes.push({ key: "messages", title: t("panels.notes.messages", { count: here.zeroCostMessageCount }), body: t("panels.notes.messagesBody") });
  if (here.unvaluedRewardCount > 0) notes.push({ key: "gifts", title: t("panels.notes.gifts", { count: here.unvaluedRewardCount }), body: t("panels.notes.giftsBody") });
  if (overview.noPriceCount > 0) notes.push({ key: "noPrice", title: t("panels.notes.noPrice", { count: overview.noPriceCount }), body: t("panels.notes.noPriceBody") });

  return (
    <>
      <KpiRow testId="costs-cards">{tiles.map(tile)}</KpiRow>
      {notice}

      <DashboardPanel testId="costs-trend" title={t("panels.trend.title")} subtitle={t("panels.trend.subtitle")} helpLabel={r("help")} help={t("panels.trend.help")}>
        <TrendLine series={main.series} groups={main.groups} axisText={short} caption={t("panels.trend.caption")} testId="costs-chart-trend" />
      </DashboardPanel>

      <PanelGrid>
        <DashboardPanel testId="costs-costtrend" title={t("panels.costs.title")} subtitle={t("panels.costs.subtitle")}>
          {costsDrawnEmpty ? (
            <p className="text-sm text-muted-foreground" data-testid="costs-chart-costs-empty">
              {t("panels.costs.empty")}
            </p>
          ) : (
            <TrendLine series={costs.series} groups={costs.groups} axisText={short} caption={t("panels.costs.caption")} testId="costs-chart-costs" />
          )}
        </DashboardPanel>

        {ranking.length > 1 ? (
          <DashboardPanel testId="costs-branches" title={t("panels.branches.title")} subtitle={t("panels.branches.subtitle")}>
            <BarList framed={false} items={branchItems} caption={t("panels.branches.caption", month)} testId="costs-chart-branches" />
          </DashboardPanel>
        ) : null}

        <DashboardPanel className="lg:col-span-2" testId="costs-courses" title={t("panels.courses.title")} subtitle={t("panels.courses.subtitle")} helpLabel={t("panels.courses.helpLabel")} help={t("panels.courses.help")} actions={here.provisional ? <span className="rounded-sm border border-dashed border-foreground px-1.5 text-xs text-foreground">{t("provisional")}</span> : undefined}>
          <BarList framed={false} items={courseItems} caption={t("panels.courses.caption", month)} testId="costs-chart-courses" />
          <p className="text-sm text-muted-foreground" data-testid="costs-course-sum">
            {t(courseSum < 0 ? "panels.courses.sumNegative" : "panels.courses.sum", { scope: scopeName, amount: short(Math.abs(courseSum)).replace(MINUS, "") })}
          </p>
        </DashboardPanel>

        <DashboardPanel className={notes.length === 0 ? "lg:col-span-2" : undefined} testId="costs-reference" title={t("panels.reference.title")} subtitle={t("panels.reference.subtitle")}>
          <ul className="flex flex-col divide-y">
            <ReferenceRow testId="costs-ref-discounts" label={t("panels.reference.discounts")} note={t("panels.reference.discountsNote", { count: extras.discountCount })} value={short(here.discountVnd)} full={formatVnd(here.discountVnd)} />
            <ReferenceRow testId="costs-ref-rewards" label={t("panels.reference.rewards")} note={t("panels.reference.rewardsNote", { count: extras.rewardCount })} value={short(here.referralRewardVnd)} full={formatVnd(here.referralRewardVnd)} extra={here.unvaluedRewardCount > 0 ? t("panels.notes.gifts", { count: here.unvaluedRewardCount }) : undefined} />
          </ul>
        </DashboardPanel>

        {notes.length > 0 ? (
          <DashboardPanel testId="costs-notes" title={t("panels.notes.title")} actions={<span className="rounded-full bg-muted px-2 py-0.5 text-xs">{t("panels.notes.badge", { count: notes.length })}</span>}>
            <ul className="flex flex-col gap-3">
              {notes.map((n) => (
                <li key={n.key} className="text-sm" data-testid={`costs-note-${n.key}`}>
                  <strong className="font-semibold">{n.title}</strong>
                  <p className="text-muted-foreground">{n.body}</p>
                </li>
              ))}
            </ul>
          </DashboardPanel>
        ) : null}
      </PanelGrid>

      <details className="group rounded-xl border bg-card p-3 shadow-sm lg:p-5" data-testid="costs-data">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8">{r("showTable")}</summary>
        <div className="mt-3 flex flex-col gap-6">
          <MonthsTable overview={overview} branchId={scopeBranch} />
          <CoursesTable overview={overview} scope={scopeName} />
        </div>
      </details>
    </>
  );
}

function ReferenceRow({ testId, label, note, value, full, extra }: { testId: string; label: string; note: string; value: string; full: string; extra?: string }) {
  return (
    <li className="flex items-start justify-between gap-3 py-2" data-testid={testId}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <strong className="text-sm font-semibold">{label}</strong>
        <span className="text-xs text-muted-foreground">{note}</span>
        {extra ? <span className="text-xs font-medium">{extra}</span> : null}
      </div>
      <span className="shrink-0 whitespace-nowrap text-lg font-semibold tabular-nums" data-testid={`${testId}-value`}>
        <span aria-hidden>{value}</span>
        <span className="sr-only">{full}</span>
      </span>
    </li>
  );
}

const signedFull = (n: number) => (n < 0 ? `${MINUS}${formatVnd(-n)}` : formatVnd(n));

function MonthsTable({ overview, branchId }: { overview: OwnerMarginOverview; branchId: string | null }) {
  const t = useTranslations("ownerOverview.costs");
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="costs-table-months">
      <h3 className="text-sm font-semibold">{t("table.months")}</h3>
      <div className="overflow-x-auto" role="region" tabIndex={0} aria-label={t("table.months")}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("table.month")}</TableHead>
              {(["revenue", "pay", "commission", "messages", "margin", "pending", "discounts", "rewards"] as const).map((k) => (
                <TableHead key={k} className="text-right">
                  {t(`table.${k}`)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {[...overview.months].reverse().map((m) => {
              const f = branchId === null ? m.total : m.byBranch[branchId];
              if (!f) return null;
              const label = t("monthLabel", { month: Number(m.month.slice(5)), year: m.month.slice(0, 4) });
              const pend = f.pendingPayVnd + f.pendingCommissionVnd;
              const cell = (key: string, v: number, strong = false) => (
                <TableCell key={key} className={cn("text-right tabular-nums", strong && "font-semibold")} data-testid={`costs-cell-${key}-${m.month}`} data-value={v}>
                  {key === "pending" && v === 0 ? "–" : signedFull(v)}
                </TableCell>
              );
              return (
                <TableRow key={m.month} data-testid={`costs-row-${m.month}`} className={f.provisional ? "border-dashed" : undefined}>
                  <TableCell className="whitespace-nowrap">{f.provisional ? t("table.provisionalRow", { month: label, provisional: t("provisional") }) : label}</TableCell>
                  {cell("revenue", f.earnedVnd)}
                  {cell("pay", f.payVnd)}
                  {cell("commission", f.commissionVnd)}
                  {cell("messages", f.messageVnd)}
                  {cell("margin", f.marginVnd, true)}
                  {cell("pending", pend)}
                  {cell("discounts", f.discountVnd)}
                  {cell("rewards", f.referralRewardVnd)}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function CoursesTable({ overview, scope }: { overview: OwnerMarginOverview; scope: string }) {
  const t = useTranslations("ownerOverview.costs");
  const caption = t("table.courses", { month: Number(overview.month.slice(5)), year: overview.month.slice(0, 4), scope });
  const sum = (pick: (c: OwnerMarginOverview["courses"][number]) => number) => overview.courses.reduce((n, c) => n + pick(c), 0);
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="costs-table-courses">
      <h3 className="text-sm font-semibold">{caption}</h3>
      <div className="overflow-x-auto" role="region" tabIndex={0} aria-label={caption}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("table.course")}</TableHead>
              {(["revenue", "pay", "commission", "messages", "margin"] as const).map((k) => (
                <TableHead key={k} className="text-right">
                  {t(`table.${k}`)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {overview.courses.map((c) => (
              <TableRow key={c.courseId ?? "none"} data-testid={`costs-course-row-${c.courseId ?? "none"}`}>
                <TableCell>
                  {c.courseId === null ? t("panels.courses.notSplit") : (c.courseName ?? "—")}
                  {c.provisional ? <span className="ml-1 rounded-sm border border-dashed border-foreground px-1.5 text-xs">{t("provisional")}</span> : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">{c.earnedVnd === 0 && c.courseId === null ? "–" : signedFull(c.earnedVnd)}</TableCell>
                <TableCell className="text-right tabular-nums">{signedFull(c.payVnd)}</TableCell>
                <TableCell className="text-right tabular-nums">{signedFull(c.commissionVnd)}</TableCell>
                <TableCell className="text-right tabular-nums">{signedFull(c.messageVnd)}</TableCell>
                <TableCell className="text-right font-semibold tabular-nums" data-testid={`costs-course-margin-${c.courseId ?? "none"}`} data-value={c.marginVnd}>
                  {signedFull(c.marginVnd)}
                </TableCell>
              </TableRow>
            ))}
            <TableRow data-testid="costs-course-total">
              <TableCell className="font-semibold">{t("table.total")}</TableCell>
              <TableCell className="text-right tabular-nums">{signedFull(sum((c) => c.earnedVnd))}</TableCell>
              <TableCell className="text-right tabular-nums">{signedFull(sum((c) => c.payVnd))}</TableCell>
              <TableCell className="text-right tabular-nums">{signedFull(sum((c) => c.commissionVnd))}</TableCell>
              <TableCell className="text-right tabular-nums">{signedFull(sum((c) => c.messageVnd))}</TableCell>
              <TableCell className="text-right font-semibold tabular-nums" data-testid="costs-course-total-margin" data-value={sum((c) => c.marginVnd)}>
                {signedFull(sum((c) => c.marginVnd))}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

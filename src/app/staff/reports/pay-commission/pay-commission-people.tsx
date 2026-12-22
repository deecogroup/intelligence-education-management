import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel } from "@/components/charts/dashboard-panel";
import { compactVnd } from "@/components/charts/figures";
import { Badge } from "@/components/ui/badge";
import { STACKED_ON_PHONE, Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PEOPLE_PANEL_LIMIT, type PeoplePanel, type RankedPerson } from "@/features/finance-reports/pay-commission-people-model";
import { formatVnd } from "@/lib/format/money";

// Per-person panels of the pay and commission report (issue #414, docs/design/report-dashboards.md section 6): "Lương theo
// giáo viên" and "Hoa hồng theo tư vấn viên", a ranked list of at most 6 people plus "Còn lại (N ...)", all on one bar scale.
// The bar and the share are the approved amount only; the provisional amount is text under the name and in the accessible
// name, never in the bar. No row is a link (a person's statements are not a filter of any list). The folded table holds every
// person with a "Tạm tính" column. The panel arrives without person ids (pay-commission-people-model.ts).
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

type Kind = PeoplePanel["kind"];
const ids = (kind: Kind) => (kind === "teacher" ? "pay" : "commission");

function useShort() {
  const t = useTranslations("payCommissionReport");
  return (n: number) => {
    const c = compactVnd(n);
    return t(`charts.compact.${c.unit}`, { value: number.format(c.value) });
  };
}

export function PeopleBarPanel({ panel, viewAllHref }: { panel: PeoplePanel; viewAllHref: string }) {
  const t = useTranslations("payCommissionReport.people");
  const short = useShort();
  const key = ids(panel.kind);
  const name = (p: { name: string | null }) => p.name ?? t("noName");
  const text = (approved: number, percent: number | null, provisional: number, who: string, unpriced = 0) =>
    (percent === null ? t("label", { name: who, amount: formatVnd(approved) }) : t("labelShare", { name: who, amount: formatVnd(approved), percent })) +
    (provisional !== 0 ? t("labelProvisional", { amount: formatVnd(provisional) }) : "") +
    (unpriced > 0 ? t("labelUnpriced", { count: unpriced }) : "");
  const row = (k: string, label: string, approved: number, sharePercent: number | null, provisional: number, unpriced: number, testId: string): BarListItem => {
    const percent = anyNegative ? null : sharePercent;
    return {
    key: k,
    label,
    value: approved,
    valueText: percent === null ? short(approved) : t("valueShare", { amount: short(approved), percent }),
    note: provisional !== 0 ? t("provisionalNote", { amount: short(provisional) }) : undefined,
    href: null,
    ariaLabel: text(approved, percent, provisional, label, unpriced),
    testId,
    };
  };
  // With one person more than the limit "Còn lại (1 ...)" would only hide a name: list everyone then (the model cuts at the limit).
  const listAll = panel.personCount <= PEOPLE_PANEL_LIMIT + 1;
  // A share of a total that has a negative person in it can pass 100%: show no share then (like the model's null-share rule).
  const anyNegative = panel.all.some((p) => p.approvedVnd < 0);
  const shown = listAll ? panel.all : panel.top;
  const rest = listAll ? null : panel.rest;
  const items: BarListItem[] = [
    ...shown.map((p: RankedPerson) => row(`p${p.rank}`, name(p), p.approvedVnd, p.sharePercent, p.provisionalVnd, p.unpricedLineCount, `pc-people-${key}-row-${p.rank}`)),
    ...(rest ? [row("rest", t(panel.kind === "teacher" ? "restTeacher" : "restSalesperson", { count: rest.count }), rest.approvedVnd, rest.sharePercent, rest.provisionalVnd, 0, `pc-people-${key}-rest`)] : []),
  ];
  return (
    <DashboardPanel testId={`pc-people-${key}`} title={t(panel.kind === "teacher" ? "payTitle" : "commissionTitle")} subtitle={t("subtitle")} className="h-full">
      {items.length === 0 ? <p className="text-sm text-muted-foreground" data-testid={`pc-people-${key}-empty`}>{t("empty")}</p> : null}
      {items.length > 0 ? <BarList framed={false} items={items} caption={t(panel.kind === "teacher" ? "payCaption" : "commissionCaption")} testId={`pc-people-${key}-list`} /> : null}
      {rest ? (
        <Link
          href={viewAllHref}
          data-testid={`pc-people-${key}-all`}
          className="inline-flex min-h-touch items-center self-start rounded-md border px-3 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8"
        >
          {t("viewAll")}
        </Link>
      ) : null}
    </DashboardPanel>
  );
}

/** Folded table: every person, ranked, with approved and provisional apart. */
export function PeopleTable({ panel }: { panel: PeoplePanel }) {
  const t = useTranslations("payCommissionReport");
  const p = useTranslations("payCommissionReport.people");
  const key = ids(panel.kind);
  if (panel.personCount === 0) return null;
  const label = (text: string) => <span className="mr-2 text-xs text-muted-foreground md:hidden">{text}</span>;
  const provisional = (v: number, flag: boolean) =>
    v !== 0 || flag ? (
      <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
        <Badge variant="warning">{t("provisional")}</Badge>
        {v !== 0 ? <span>{formatVnd(v)}</span> : null}
      </span>
    ) : (
      p("none")
    );
  const withUnpriced = panel.kind === "teacher" && panel.all.some((x) => x.unpricedLineCount > 0);
  return (
    <section aria-labelledby={`pc-people-${key}-table-title`} className="flex flex-col gap-2" data-testid={`pc-people-${key}-table`}>
      <h3 id={`pc-people-${key}-table-title`} className="text-sm font-semibold">
        {p(panel.kind === "teacher" ? "tableTeacher" : "tableSalesperson")}
      </h3>
      <Table className={STACKED_ON_PHONE}>
        <TableCaption className="sr-only">{p(panel.kind === "teacher" ? "tableTeacher" : "tableSalesperson")}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead className="h-auto min-w-28 py-2 whitespace-normal">{p("columnName")}</TableHead>
            <TableHead className="h-auto py-2 text-right whitespace-normal">{p("columnApproved")}</TableHead>
            <TableHead className="h-auto py-2 text-right whitespace-normal">{p("columnProvisional")}</TableHead>
            {withUnpriced ? <TableHead className="h-auto py-2 text-right whitespace-normal">{p("columnUnpriced")}</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {panel.all.map((x) => (
            <TableRow key={x.rank} data-testid={`pc-people-${key}-trow`}>
              <TableCell className="min-w-36 font-medium whitespace-normal max-md:w-full">{x.name ?? p("noName")}</TableCell>
              <TableCell className="whitespace-nowrap tabular-nums md:px-2 md:text-right" data-testid={`pc-people-${key}-cell-approved`}>
                {label(p("columnApproved"))}
                {formatVnd(x.approvedVnd)}
              </TableCell>
              <TableCell className="whitespace-nowrap tabular-nums md:px-2 md:text-right" data-testid={`pc-people-${key}-cell-provisional`}>
                {label(p("columnProvisional"))}
                {provisional(x.provisionalVnd, x.provisional)}
              </TableCell>
              {withUnpriced ? (
                <TableCell className="whitespace-nowrap tabular-nums md:px-2 md:text-right">
                  {label(p("columnUnpriced"))}
                  {x.unpricedLineCount > 0 ? x.unpricedLineCount : p("none")}
                </TableCell>
              ) : null}
            </TableRow>
          ))}
          <TableRow className="bg-muted/40 font-medium">
            <TableCell className="min-w-36 whitespace-normal max-md:w-full">{t("totalRow")}</TableCell>
            <TableCell className="whitespace-nowrap tabular-nums md:px-2 md:text-right" data-testid={`pc-people-${key}-total-approved`}>
              {label(p("columnApproved"))}
              {formatVnd(panel.totalApprovedVnd)}
            </TableCell>
            <TableCell className="whitespace-nowrap tabular-nums md:px-2 md:text-right">
              {label(p("columnProvisional"))}
              {provisional(panel.totalProvisionalVnd, false)}
            </TableCell>
            {withUnpriced ? <TableCell /> : null}
          </TableRow>
        </TableBody>
      </Table>
    </section>
  );
}

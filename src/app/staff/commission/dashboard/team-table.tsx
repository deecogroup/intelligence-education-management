import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { conversionPercent, openLeads } from "@/features/sales-dashboard/compute";
import { dashboardQuery } from "@/features/sales-dashboard/params";
import type { BranchDashboard, PersonFigures, SourceConversion } from "@/features/sales-dashboard/types";
import { progressPercent } from "@/features/sales-targets/form";
import { formatVnd } from "@/lib/format/money";

// The salesperson table of a branch for managers (issue #164), folded under "Xem bảng số liệu". Desktop first; each row is
// a stacked card on a phone, one DOM for both widths.
const GRID = "lg:grid lg:grid-cols-[minmax(0,1.7fr)_repeat(10,minmax(0,1fr))] lg:items-center lg:gap-2";

function Cell({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div role="cell" className={`flex items-baseline justify-between gap-3 lg:block ${className ?? ""}`}>
      <span className="text-xs text-muted-foreground lg:hidden">{label}</span>
      <span className="min-w-0 text-right break-words tabular-nums lg:text-left">{children}</span>
    </div>
  );
}

const sumConversion = (rows: SourceConversion[]) => ({
  leads: rows.reduce((a, r) => a + r.leads, 0),
  enrolled: rows.reduce((a, r) => a + r.enrolled, 0),
});

function TeamRow({ p, linkHref }: { p: PersonFigures; linkHref: string }) {
  const t = useTranslations("salesDashboard");
  const notSet = t("team.notSet");
  const revPct = progressPercent(p.revenueVnd, p.revenueTargetVnd);
  const conv = sumConversion(p.conversion);
  const convPct = conversionPercent(conv.enrolled, conv.leads);
  return (
    <div
      role="row"
      className={`flex flex-col gap-1 rounded-lg border bg-card p-3 text-sm lg:rounded-none lg:border-0 lg:border-b lg:bg-transparent lg:px-2 lg:py-2 lg:text-xs ${GRID}`}
      data-testid="sd-team-row"
      data-user-id={p.salesUserId}
    >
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


const HEAD = ["revenue", "revenueTarget", "progress", "enrolments", "enrolmentTarget", "new", "renewal", "open", "conversion", "rank"] as const;

export function TeamTable({ branch, focus, month, months }: { branch: BranchDashboard; focus: PersonFigures | undefined; month: string; months: number }) {
  const t = useTranslations("salesDashboard");
  const rows = focus ? [focus] : branch.people;
  if (rows.length === 0) return <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{t("empty.title")}</p>;
  return (
    <div role="table" aria-label={t("team.label")} className="flex flex-col gap-3 lg:gap-0 lg:rounded-lg lg:border" data-testid="sd-team-table">
      <div role="row" className={`hidden bg-muted/50 px-2 py-2 text-xs font-medium text-muted-foreground ${GRID}`}>
        <div role="columnheader">{t("team.columns.person")}</div>
        {HEAD.map((h) => (
          <div key={h} role="columnheader">
            {t(`team.columns.${h}`)}
          </div>
        ))}
      </div>
      {rows.map((p) => (
        <TeamRow key={p.salesUserId} p={p} linkHref={`/staff/commission/dashboard${dashboardQuery({ month, months, branchId: branch.branchId, salesUserId: p.salesUserId })}`} />
      ))}
    </div>
  );
}

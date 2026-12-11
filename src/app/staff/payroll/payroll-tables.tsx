import Link from "next/link";
import { useTranslations } from "next-intl";
import { STACKED_ON_PHONE, Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TREND_PERIODS } from "@/features/payroll/overview-chart";
import { branchComparisonRows, type PeriodSummary } from "@/features/payroll/overview-model";
import { formatDateRange } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";

// The folded tables behind the payroll dashboard (docs/specs/reports.md section 3): the same integers as the charts, with the
// full amounts, as the text alternative. Server components.
function Cell({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
  return (
    <TableCell className="text-right tabular-nums max-md:text-left" data-testid={testId}>
      <span className="mr-2 text-xs text-muted-foreground md:hidden">{label}</span>
      {children}
    </TableCell>
  );
}

/** The periods of the trend, newest first, with approved, draft and total amounts. */
export function TrendTable({ periods }: { periods: PeriodSummary[] }) {
  const t = useTranslations("payroll.charts");
  return (
    <Table className={STACKED_ON_PHONE} data-testid="payroll-trend-table">
      <TableCaption className="sr-only">{t("table.caption")}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{t("table.period")}</TableHead>
          <TableHead className="text-right">{t("table.approved")}</TableHead>
          <TableHead className="text-right">{t("table.draft")}</TableHead>
          <TableHead className="text-right">{t("table.total")}</TableHead>
          <TableHead className="text-right">{t("table.teachers")}</TableHead>
          <TableHead className="text-right">{t("table.sessions")}</TableHead>
          <TableHead className="text-right">{t("table.unpriced")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {periods.slice(0, TREND_PERIODS).map((p) => (
          <TableRow key={p.id} data-testid="payroll-trend-row" data-period-id={p.id}>
            <TableCell className="font-medium max-md:w-full">
              <Link href={`/staff/payroll/${p.id}`} className="underline-offset-4 hover:underline">
                {formatDateRange(p.startsOn, p.endsOn)}
              </Link>
            </TableCell>
            <Cell label={t("table.approved")} testId="payroll-trend-approved">
              {formatVnd(p.approvedVnd)}
            </Cell>
            <Cell label={t("table.draft")} testId="payroll-trend-draft">
              {formatVnd(p.draftVnd)}
            </Cell>
            <Cell label={t("table.total")} testId="payroll-trend-total">
              {formatVnd(p.totalVnd)}
            </Cell>
            <Cell label={t("table.teachers")}>{p.teacherCount}</Cell>
            <Cell label={t("table.sessions")}>{p.sessionCount}</Cell>
            <Cell label={t("table.unpriced")}>{p.unpricedLineCount}</Cell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** The branch figures of one period (several branches only). */
export function BranchTable({ period, branches }: { period: PeriodSummary; branches: { id: string; name: string; status?: string }[] }) {
  const t = useTranslations("payroll.charts");
  const rows = branchComparisonRows(branches, period.branches);
  return (
    <Table className={STACKED_ON_PHONE} data-testid="payroll-branch-table">
      <TableCaption className="sr-only">{t("table.branchCaption", { period: formatDateRange(period.startsOn, period.endsOn) })}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{t("table.branch")}</TableHead>
          <TableHead className="text-right">{t("table.approved")}</TableHead>
          <TableHead className="text-right">{t("table.draft")}</TableHead>
          <TableHead className="text-right">{t("table.total")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((b) => (
          <TableRow key={b.branchId} data-testid="payroll-branch-row" data-branch-id={b.branchId}>
            <TableCell className="font-medium max-md:w-full">{b.branchName}</TableCell>
            {(
              [
                ["approved", b.approvedVnd],
                ["draft", b.draftVnd],
                ["total", b.approvedVnd + b.draftVnd],
              ] as const
            ).map(([k, v]) => (
              <Cell key={k} label={t(`table.${k}`)} testId={`payroll-branch-${k}`}>
                {formatVnd(v)}
              </Cell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

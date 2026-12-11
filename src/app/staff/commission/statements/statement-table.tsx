import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CommissionStatementSummary } from "@/features/commission-statements/service";
import { formatVnd } from "@/lib/format/money";

/** Status badge: always text, never colour alone. */
export function StatementStatus({ status }: { status: CommissionStatementSummary["status"] }) {
  const t = useTranslations("commissionStatements");
  return (
    <Badge variant={status === "approved" ? "success" : "warning"} data-testid="statement-status">
      {t(`status.${status}`)}
    </Badge>
  );
}

// Statements as a table from lg up and one card per statement below (sales read them on a phone).
// `showSales` and `showBranch` hide the columns that carry no information for the viewer.
export function StatementTable({ statements, showSales, showBranch, showTotals }: { statements: CommissionStatementSummary[]; showSales: boolean; showBranch: boolean; showTotals: boolean }) {
  const t = useTranslations("commissionStatements");
  const sum = (pick: (s: CommissionStatementSummary) => number) => statements.reduce((n, s) => n + pick(s), 0);
  const href = (s: CommissionStatementSummary) => `/staff/commission/statements/${s.id}`;
  return (
    <>
      <div className="hidden text-sm lg:block" data-testid="statement-table">
        <Table>
          <TableHeader>
            <TableRow>
              {showSales ? <TableHead>{t("list.columns.salesperson")}</TableHead> : null}
              {showBranch ? <TableHead>{t("list.columns.branch")}</TableHead> : null}
              <TableHead>{t("list.columns.status")}</TableHead>
              <TableHead className="text-right">{t("list.columns.lines")}</TableHead>
              <TableHead className="text-right">{t("list.columns.revenue")}</TableHead>
              <TableHead className="text-right">{t("list.columns.linesTotal")}</TableHead>
              <TableHead className="text-right">{t("list.columns.tierBonus")}</TableHead>
              <TableHead className="text-right">{t("list.columns.total")}</TableHead>
              <TableHead>
                <span className="sr-only">{t("list.view")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {statements.map((s) => (
              <TableRow key={s.id} data-testid="statement-row">
                {showSales ? <TableCell className="font-medium">{s.salesName}</TableCell> : null}
                {showBranch ? <TableCell>{s.branchName}</TableCell> : null}
                <TableCell>
                  <StatementStatus status={s.status} />
                </TableCell>
                <TableCell className="text-right tabular-nums">{s.lineCount}</TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">{formatVnd(s.revenueVnd)}</TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">{formatVnd(s.linesTotalVnd)}</TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">{formatVnd(s.tierBonusVnd)}</TableCell>
                <TableCell className="text-right font-medium whitespace-nowrap tabular-nums" data-testid="statement-total">
                  {formatVnd(s.totalVnd)}
                </TableCell>
                <TableCell className="text-right">
                  <Link href={href(s)} className="whitespace-nowrap text-primary underline-offset-4 hover:underline" data-testid="statement-link">
                    {t("list.view")}
                  </Link>
                </TableCell>
              </TableRow>
            ))}
            {showTotals ? (
              <TableRow>
                <TableCell colSpan={(showSales ? 1 : 0) + (showBranch ? 1 : 0) + 2} className="font-semibold">
                  {t("list.totalsRow")}
                </TableCell>
                <TableCell className="text-right font-semibold whitespace-nowrap tabular-nums">{formatVnd(sum((s) => s.revenueVnd))}</TableCell>
                <TableCell className="text-right font-semibold whitespace-nowrap tabular-nums">{formatVnd(sum((s) => s.linesTotalVnd))}</TableCell>
                <TableCell className="text-right font-semibold whitespace-nowrap tabular-nums">{formatVnd(sum((s) => s.tierBonusVnd))}</TableCell>
                <TableCell className="text-right font-semibold whitespace-nowrap tabular-nums">{formatVnd(sum((s) => s.totalVnd))}</TableCell>
                <TableCell />
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 lg:hidden" data-testid="statement-cards">
        {statements.map((s) => (
          <li key={s.id} className="min-w-0 rounded-lg border p-3" data-testid="statement-card">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                {showSales ? <div className="font-medium break-words">{s.salesName}</div> : null}
                {showBranch ? <div className="text-xs text-muted-foreground">{s.branchName}</div> : null}
              </div>
              <StatementStatus status={s.status} />
            </div>
            <dl className="mt-2 grid grid-cols-1 gap-1 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{t("list.columns.lines")}</dt>
                <dd className="text-right tabular-nums">{s.lineCount}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{t("list.columns.linesTotal")}</dt>
                <dd className="text-right tabular-nums">{formatVnd(s.linesTotalVnd)}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{t("list.columns.tierBonus")}</dt>
                <dd className="text-right tabular-nums">{formatVnd(s.tierBonusVnd)}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{t("list.columns.total")}</dt>
                <dd className="text-right font-semibold tabular-nums" data-testid="statement-total">
                  {formatVnd(s.totalVnd)}
                </dd>
              </div>
            </dl>
            <Link href={href(s)} className="mt-3 inline-flex min-h-touch items-center text-sm text-primary underline-offset-4 hover:underline" data-testid="statement-link">
              {t("list.view")}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

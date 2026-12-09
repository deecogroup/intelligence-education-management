import Link from "next/link";
import { useTranslations } from "next-intl";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CommissionSummary } from "@/features/commission/service";
import { formatVnd } from "@/lib/format/money";

// Commission per salesperson and branch (issue #152), for the owner, branch managers and accountants:
// a table from lg up, one card per row below. Each row opens the salesperson's lines (?salesUserId=).
export function CommissionTeam({ summary, linesHref }: { summary: CommissionSummary; linesHref: (row: { salesUserId: string; branchId: string }) => string }) {
  const t = useTranslations("commission");
  return (
    <>
      <div className="hidden text-sm lg:block" data-testid="commission-team-table">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.sales")}</TableHead>
              <TableHead>{t("columns.branch")}</TableHead>
              <TableHead className="text-right">{t("columns.lines")}</TableHead>
              <TableHead className="text-right">{t("columns.base")}</TableHead>
              <TableHead className="text-right">{t("columns.amount")}</TableHead>
              <TableHead>
                <span className="sr-only">{t("team.viewLines")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {summary.rows.map((r) => (
              <TableRow key={`${r.salesUserId}-${r.branchId}`} data-testid="commission-team-row">
                <TableCell className="font-medium">{r.salesName}</TableCell>
                <TableCell>{r.branchName}</TableCell>
                <TableCell className="text-right tabular-nums">{r.lineCount}</TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">{formatVnd(r.baseVnd)}</TableCell>
                <TableCell className="text-right font-medium whitespace-nowrap tabular-nums" data-testid="commission-team-amount">
                  {formatVnd(r.amountVnd)}
                </TableCell>
                <TableCell className="text-right">
                  <Link href={linesHref(r)} className="text-primary underline-offset-4 hover:underline">
                    {t("team.viewLines")}
                  </Link>
                </TableCell>
              </TableRow>
            ))}
            <TableRow>
              <TableCell colSpan={3} className="font-semibold">
                {t("team.totalRow")}
              </TableCell>
              <TableCell className="text-right font-semibold whitespace-nowrap tabular-nums">{formatVnd(summary.totals.baseVnd)}</TableCell>
              <TableCell className="text-right font-semibold whitespace-nowrap tabular-nums">{formatVnd(summary.totals.amountVnd)}</TableCell>
              <TableCell />
            </TableRow>
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 lg:hidden" data-testid="commission-team-cards">
        {summary.rows.map((r) => (
          <li key={`${r.salesUserId}-${r.branchId}`} className="min-w-0 rounded-lg border p-3" data-testid="commission-team-card">
            <div className="font-medium break-words">{r.salesName}</div>
            <div className="text-xs text-muted-foreground">{r.branchName}</div>
            <dl className="mt-2 grid grid-cols-1 gap-1 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{t("columns.base")}</dt>
                <dd className="tabular-nums">{formatVnd(r.baseVnd)}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{t("columns.amount")}</dt>
                <dd className="font-semibold tabular-nums">{formatVnd(r.amountVnd)}</dd>
              </div>
            </dl>
            <Link href={linesHref(r)} className="mt-2 inline-block text-sm text-primary underline-offset-4 hover:underline">
              {t("team.viewLines")}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

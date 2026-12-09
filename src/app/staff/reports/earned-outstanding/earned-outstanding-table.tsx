import { useTranslations } from "next-intl";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatVnd } from "@/lib/format/money";
import type { EarnedOutstandingGroup } from "@/modules/records";

type Row = EarnedOutstandingGroup & { branchName: string; courseName: string };

// Earned and outstanding per branch and course (issue #168). Desktop (lg and up): a table with a
// total row; below lg one card per branch and course. No page overflow at 375 px: cards wrap.
export function EarnedOutstandingTable({ rows, total, showBranch }: { rows: Row[]; total: EarnedOutstandingGroup; showBranch: boolean }) {
  const t = useTranslations("earnedOutstanding");
  const figures = (r: EarnedOutstandingGroup) =>
    [
      ["earnedInPeriod", r.earnedInPeriodVnd],
      ["earnedToDate", r.earnedToDateVnd],
      ["paid", r.paidVnd],
      ["receivedNotEarned", r.receivedNotEarnedVnd],
      ["outstanding", r.outstandingVnd],
    ] as const;
  return (
    <>
      <div className="hidden lg:block [&_td]:px-2 [&_th]:px-2" data-testid="earned-table">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.course")}</TableHead>
              {figures(total).map(([k]) => (
                <TableHead key={k} className="text-right">
                  {t(`columns.${k}`)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={`${r.branchId}-${r.courseId}`} data-testid="earned-row">
                <TableCell className="min-w-40">
                  <div className="font-medium">{r.courseName}</div>
                  {showBranch ? <div className="text-xs text-muted-foreground">{r.branchName}</div> : null}
                </TableCell>
                {figures(r).map(([k, v]) => (
                  <TableCell key={k} className="text-right whitespace-nowrap tabular-nums" data-testid={`earned-row-${k}`}>
                    {formatVnd(v)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
            <TableRow data-testid="earned-total-row">
              <TableCell className="font-semibold">{t("export.totals")}</TableCell>
              {figures(total).map(([k, v]) => (
                <TableCell key={k} className="text-right font-semibold whitespace-nowrap tabular-nums">
                  {formatVnd(v)}
                </TableCell>
              ))}
            </TableRow>
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 lg:hidden" data-testid="earned-cards">
        {rows.map((r) => (
          <li key={`${r.branchId}-${r.courseId}`} className="min-w-0 rounded-lg border p-3" data-testid="earned-card">
            <div className="font-medium break-words">{r.courseName}</div>
            {showBranch ? <div className="text-xs text-muted-foreground">{r.branchName}</div> : null}
            <dl className="mt-2 grid grid-cols-1 gap-1 text-sm">
              {figures(r).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{t(`columns.${k}`)}</dt>
                  <dd className="text-right tabular-nums">{formatVnd(v)}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

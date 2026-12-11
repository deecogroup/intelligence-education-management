import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import type { OverdueRow } from "@/modules/records";
import { ageBucketOf } from "@/modules/records/overdue-params";

const enrolmentHref = (r: OverdueRow) => `/staff/students/${r.studentId}/enrolments/${r.enrolmentId}`;

// Overdue list rows (issue #118). Desktop (lg and up): a table with the student's name as a real
// link to the enrolment (payments and schedule); below lg one card per enrolment, itself a link.
// No page overflow at 375 px: cards wrap, long notes break.
export function OverdueList({ rows, showBranch }: { rows: OverdueRow[]; showBranch: boolean }) {
  const t = useTranslations("overdueList");
  const studentName = (r: OverdueRow) => r.studentName ?? t("unknownStudent");
  const days = (r: OverdueRow) => (
    <Badge variant={ageBucketOf(r.daysOverdue) === "0-7" ? "warning" : "destructive"}>{t("days", { count: r.daysOverdue })}</Badge>
  );
  const note = (r: OverdueRow) =>
    r.lastContact ? (
      <>
        <span className="break-words">{r.lastContact.note}</span>
        <span className="block text-xs text-muted-foreground">
          {formatDate(r.lastContact.on)}
          {r.lastContact.byName ? ` · ${r.lastContact.byName}` : ""}
        </span>
      </>
    ) : (
      <span className="text-muted-foreground">{t("noContact")}</span>
    );
  return (
    <>
      <div className="hidden lg:block [&_td]:px-2 [&_th]:px-2" data-testid="overdue-table">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.student")}</TableHead>
              <TableHead>{t("columns.course")}</TableHead>
              <TableHead className="text-right">{t("columns.amount")}</TableHead>
              <TableHead>{t("columns.days")}</TableHead>
              <TableHead>{t("columns.salesperson")}</TableHead>
              <TableHead className="min-w-48">{t("columns.lastContact")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.enrolmentId} data-testid="overdue-row">
                <TableCell className="min-w-40">
                  <Link href={enrolmentHref(r)} className="font-medium text-primary-text underline-offset-4 hover:underline" aria-label={t("rowLink", { name: studentName(r) })}>
                    {studentName(r)}
                  </Link>
                  <div className="text-xs text-muted-foreground tabular-nums">{r.studentCode ?? ""}</div>
                </TableCell>
                <TableCell className="min-w-36">
                  <div>{r.courseName}</div>
                  {showBranch ? <div className="text-xs text-muted-foreground">{r.branchName}</div> : null}
                </TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums" data-testid="overdue-amount">
                  {formatVnd(r.overdueVnd)}
                  <div className="text-xs text-muted-foreground">{t("since", { date: formatDate(r.overdueSince) })}</div>
                </TableCell>
                <TableCell data-testid="overdue-days">{days(r)}</TableCell>
                <TableCell className="min-w-32">{r.salespersonName ?? "—"}</TableCell>
                <TableCell>{note(r)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 lg:hidden" data-testid="overdue-cards">
        {rows.map((r) => (
          <li key={r.enrolmentId}>
            <Link
              href={enrolmentHref(r)}
              data-testid="overdue-card"
              className="flex flex-col gap-1 rounded-lg border p-4 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
            >
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0 font-medium break-words text-primary-text">{studentName(r)}</span>
                {days(r)}
              </span>
              <span className="text-sm text-muted-foreground tabular-nums">{r.studentCode ?? ""}</span>
              <span className="text-sm break-words">
                {r.courseName}
                {showBranch && r.branchName ? ` · ${r.branchName}` : ""}
              </span>
              <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted-foreground">{t("columns.amount")}</dt>
                <dd className="text-right tabular-nums">{formatVnd(r.overdueVnd)}</dd>
                <dt className="text-muted-foreground">{t("columns.since")}</dt>
                <dd className="text-right tabular-nums">{formatDate(r.overdueSince)}</dd>
                <dt className="text-muted-foreground">{t("columns.salesperson")}</dt>
                <dd className="text-right break-words">{r.salespersonName ?? "—"}</dd>
              </dl>
              <span className="mt-1 text-sm">
                <span className="text-muted-foreground">{t("columns.lastContact")}: </span>
                {note(r)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

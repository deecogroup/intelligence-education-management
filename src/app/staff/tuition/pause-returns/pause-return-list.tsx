import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { PauseReturnItem } from "@/features/pauses/service";
import { formatDate, formatDateTime } from "@/lib/format/date";

const enrolmentHref = (r: PauseReturnItem) => `/staff/students/${r.studentId}/enrolments/${r.enrolmentId}`;

// Rows of the returns list (issue #123 AC3). Desktop (lg and up): a table with the student's name as
// a real link to the enrolment (where the pause is changed); below lg one card per pause. A student
// whose class has no session left, or who has no class, is highlighted with a badge and a line of
// text, never by colour alone. No page overflow at 375 px.
export function PauseReturnList({ rows, showBranch, timeZone }: { rows: PauseReturnItem[]; showBranch: boolean; timeZone: string }) {
  const t = useTranslations("pauseReturns");
  const state = (r: PauseReturnItem) => (
    <div className="flex flex-col items-start gap-1" data-testid="pause-return-state" data-state={r.state}>
      <Badge variant={r.alert ? "warning" : "secondary"}>{t(`state.${r.state}`)}</Badge>
      <span className="text-sm break-words">
        {r.state === "returns"
          ? t("stateDetail.returns", { className: r.className ?? "", session: r.nextSessionAt ? formatDateTime(r.nextSessionAt, timeZone) : "" })
          : t(`stateDetail.${r.state}`)}
      </span>
    </div>
  );
  return (
    <>
      <div className="hidden lg:block [&_td]:px-2 [&_th]:px-2" data-testid="pause-return-table">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.student")}</TableHead>
              <TableHead>{t("columns.course")}</TableHead>
              <TableHead>{t("columns.pause")}</TableHead>
              <TableHead>{t("columns.returnOn")}</TableHead>
              <TableHead className="min-w-56">{t("columns.state")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.pauseId} data-testid="pause-return-row" data-alert={r.alert}>
                <TableCell className="min-w-40">
                  <Link href={enrolmentHref(r)} className="font-medium text-primary-text underline-offset-4 hover:underline" aria-label={t("rowLink", { name: r.studentName })}>
                    {r.studentName}
                  </Link>
                  <div className="text-xs text-muted-foreground tabular-nums">{r.studentCode}</div>
                </TableCell>
                <TableCell className="min-w-36">
                  <div>{r.courseName}</div>
                  {showBranch ? <div className="text-xs text-muted-foreground">{r.branchName}</div> : null}
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  {formatDate(r.startsOn)} – {formatDate(r.endsOn)}
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">{formatDate(r.returnOn)}</TableCell>
                <TableCell>{state(r)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 lg:hidden" data-testid="pause-return-cards">
        {rows.map((r) => (
          <li key={r.pauseId}>
            <Link
              href={enrolmentHref(r)}
              data-testid="pause-return-card"
              data-alert={r.alert}
              className="flex flex-col gap-1 rounded-lg border p-4 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
            >
              <span className="font-medium break-words">{r.studentName}</span>
              <span className="text-sm break-words text-muted-foreground">
                {r.studentCode} · {r.courseName}
                {showBranch ? ` · ${r.branchName}` : ""}
              </span>
              <span className="text-sm tabular-nums">{t("cardRange", { from: formatDate(r.startsOn), to: formatDate(r.endsOn), returnOn: formatDate(r.returnOn) })}</span>
              {state(r)}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

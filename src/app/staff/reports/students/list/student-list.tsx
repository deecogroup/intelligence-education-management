import Link from "next/link";
import { useTranslations } from "next-intl";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { StudentReportItem } from "@/features/student-reports/service";
import { formatDate } from "@/lib/format/date";

// The student list behind one figure of the Students report (issue #169): a table from lg up, one
// card per row below. A leaver now at a branch the caller does not hold has no name (placeholder).
export function StudentReportList({ items, showBranch }: { items: StudentReportItem[]; showBranch: boolean }) {
  const t = useTranslations("studentReport");
  const student = (i: StudentReportItem) => {
    if (i.studentName === null) return <span className="text-muted-foreground">{t("list.notVisible")}</span>;
    return (
      <Link href={`/staff/students/${i.studentId}`} aria-label={t("list.openStudent", { name: i.studentName })} className="font-medium underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none">
        {i.studentName}
      </Link>
    );
  };
  const details = (i: StudentReportItem): { key: string; label: string; value: string }[] =>
    i.kind === "active"
      ? [{ key: "course", label: t("columns.course"), value: i.courseNames.join(", ") }]
      : i.kind === "left"
      ? [
          { key: "leftOn", label: t("columns.leftOn"), value: formatDate(i.leftOn) },
          { key: "stay", label: t("columns.stay"), value: i.stayDays === null ? t("list.stayUnknown") : t("list.stayMonths", { value: new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(i.stayDays / 30.4) }) },
          { key: "reason", label: t("columns.reason"), value: t(`reasons.${i.leavingReason ?? "none"}`) },
          { key: "returnedOn", label: t("columns.returnedOn"), value: i.returnedOn ? formatDate(i.returnedOn) : t("list.stillLeft") },
        ]
      : [
          { key: "course", label: t("columns.course"), value: i.courseName },
          { key: "startDate", label: t("columns.startDate"), value: formatDate(i.startDate) },
          { key: "salesperson", label: t("columns.salesperson"), value: i.salespersonName ?? t("list.noSalesperson") },
        ];
  const heads = details(items[0]);
  const rowKey = (i: StudentReportItem) => (i.kind === "left" ? `${i.studentId}-${i.leftOn}-${i.month}` : i.kind === "active" ? `${i.studentId}-${i.branchId}` : i.enrolmentId);
  return (
    <>
      <div className="hidden lg:block [&_td]:px-2 [&_th]:px-2" data-testid="student-report-list-table">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.studentName")}</TableHead>
              {showBranch ? <TableHead>{t("columns.branch")}</TableHead> : null}
              {heads.map((h) => (
                <TableHead key={h.key}>{h.label}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((i) => (
              <TableRow key={rowKey(i)} data-testid="student-report-list-row">
                <TableCell>
                  {student(i)}
                  {i.studentCode ? <div className="text-xs text-muted-foreground">{i.studentCode}</div> : null}
                </TableCell>
                {showBranch ? <TableCell>{i.branchName}</TableCell> : null}
                {details(i).map((d) => (
                  <TableCell key={d.key} className="whitespace-nowrap">
                    {d.value}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 lg:hidden" data-testid="student-report-list-cards">
        {items.map((i) => (
          <li key={rowKey(i)} className="min-w-0 rounded-lg border p-3" data-testid="student-report-list-card">
            <div className="break-words">{student(i)}</div>
            <div className="text-xs text-muted-foreground break-words">
              {[i.studentCode, showBranch ? i.branchName : null].filter(Boolean).join(" · ")}
            </div>
            <dl className="mt-2 grid grid-cols-1 gap-1 text-sm">
              {details(i).map((d) => (
                <div key={d.key} className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{d.label}</dt>
                  <dd className="text-right break-words">{d.value}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

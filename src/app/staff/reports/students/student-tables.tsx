import Link from "next/link";
import { useTranslations } from "next-intl";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { StudentReportKind } from "@/db/schema";
import type { FigureKind, StudentReport, StudentReportFigures } from "@/features/student-reports/model";
import { REASON_ORDER } from "@/features/student-reports/model";
import { studentReportListQuery, type LeavingReasonKey } from "@/features/student-reports/params";
import { STUDENT_REPORT_SERIES } from "@/features/student-reports/series";

// Reports > Students (issue #169): two small tables per month and branch (enrolments; leavers with
// reasons), so none needs a horizontal scroll at 1280 px; a table from lg up and one card per row
// below (cards skip all-zero months and zero reasons, so a phone screen stays short). Every non-zero count links to the student list behind it. No money anywhere.
type Line = { key: string; month: string | null; branchId: string | null; branchName: string; combined: boolean; figures: StudentReportFigures };
type Col = { key: string; label: string; kind: StudentReportKind; reason?: LeavingReasonKey; value: (f: StudentReportFigures) => number };

export function StudentReportTables({ report, from, to, selectedBranchId, showBranch, hidden }: { report: StudentReport; from: string; to: string; selectedBranchId: string | null; showBranch: boolean; hidden: readonly FigureKind[] }) {
  const t = useTranslations("studentReport");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const branchSet = new Map(report.rows.map((r) => [r.branchId, r.branchName]));
  const multi = branchSet.size > 1;
  const singleBranchName = branchSet.size === 1 ? [...branchSet.values()][0] : null;
  const lines: Line[] = [];
  for (const c of report.combined) {
    for (const r of report.rows.filter((x) => x.month === c.month)) lines.push({ key: `${c.month}-${r.branchId}`, month: c.month, branchId: r.branchId, branchName: r.branchName, combined: false, figures: r });
    if (multi) lines.push({ key: `${c.month}-all`, month: c.month, branchId: selectedBranchId, branchName: t("allBranches"), combined: true, figures: c });
  }
  const totalLine: Line = { key: "total", month: null, branchId: selectedBranchId, branchName: "", combined: true, figures: report.total };
  const sets: { id: string; title: string; cols: Col[] }[] = [
    {
      id: "enrolments",
      title: t("sections.enrolments"),
      // Count columns come from the series registry (every measure except leavers, shown below).
      cols: STUDENT_REPORT_SERIES.filter((x) => x.kind !== "left").map((x): Col => ({ key: x.kind, label: t(`columns.${x.kind}`), kind: x.listKind, value: x.value })),
    },
    {
      id: "leavers",
      title: t("sections.leavers"),
      cols: [
        ...STUDENT_REPORT_SERIES.filter((x) => x.kind === "left").map((x): Col => ({ key: x.kind, label: t(`columns.${x.kind}`), kind: x.listKind, value: x.value })),
        ...REASON_ORDER.map((r): Col => ({ key: `reason-${r}`, label: t(`reasons.${r}`), kind: "left", reason: r, value: (f) => f.leftByReason[r] })),
      ],
    },
  ];
  const cellOf = (set: string, line: Line, c: Col) => {
    const n = c.value(line.figures);
    if (n === 0) return <span>0</span>;
    const href = `/staff/reports/students/list${studentReportListQuery({ kind: c.kind, month: line.month, leavingReason: c.reason, branchId: line.branchId, from, to, hide: hidden })}`;
    const aria = t("openList", { kind: c.reason ? `${t("kinds.left")} (${t(`reasons.${c.reason}`)})` : t(`kinds.${c.kind}`), month: line.month ? monthText(line.month) : t("totalRow"), branch: line.branchName || (singleBranchName ?? t("allBranches")), count: n });
    return (
      <Link href={href} aria-label={aria} className="font-medium underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none" data-testid={`student-report-link-${set}-${c.key}`}>
        {n}
      </Link>
    );
  };
  const lineName = (l: Line) => (l.combined ? t("allBranches") : l.branchName);
  return (
    <>
      {sets.map((set) => (
        <section key={set.id} aria-labelledby={`student-report-${set.id}-title`} className="flex flex-col gap-3" data-testid={`student-report-section-${set.id}`}>
          <h2 id={`student-report-${set.id}-title`} className="text-lg font-semibold">
            {set.title}
          </h2>
          <div className="hidden text-sm lg:block [&_td]:px-1.5 [&_th]:px-1.5">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.month")}</TableHead>
                  {set.cols.map((c) => (
                    <TableHead key={c.key} className="text-right">
                      {c.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map((l) => (
                  <TableRow key={l.key} data-testid={`student-report-row-${set.id}`} className={l.combined ? "bg-muted/40 font-medium" : undefined}>
                    <TableCell className="min-w-36">
                      <div className="font-medium">{monthText(l.month!)}</div>
                      {showBranch || l.combined ? <div className="text-xs text-muted-foreground">{lineName(l)}</div> : null}
                    </TableCell>
                    {set.cols.map((c) => (
                      <TableCell key={c.key} className="text-right whitespace-nowrap tabular-nums" data-testid={`student-report-cell-${c.key}`}>
                        {cellOf(set.id, l, c)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
                <TableRow data-testid={`student-report-total-row-${set.id}`}>
                  <TableCell className="font-semibold">{t("totalRow")}</TableCell>
                  {set.cols.map((c) => (
                    <TableCell key={c.key} className="text-right font-semibold whitespace-nowrap tabular-nums">
                      {cellOf(set.id, totalLine, c)}
                    </TableCell>
                  ))}
                </TableRow>
              </TableBody>
            </Table>
          </div>
          <ul className="flex flex-col gap-3 lg:hidden" data-testid={`student-report-cards-${set.id}`}>
            {[...lines, totalLine].filter((l) => l === totalLine || set.cols.some((c) => c.value(l.figures) > 0)).map((l) => (
              <li key={l.key} className="min-w-0 rounded-lg border p-3" data-testid={`student-report-card-${set.id}`}>
                <div className="font-medium break-words">{l.month === null ? t("totalRow") : `${monthText(l.month)} · ${lineName(l)}`}</div>
                <dl className="mt-2 grid grid-cols-1 gap-1 text-sm">
                  {set.cols.filter((c) => !c.reason || c.value(l.figures) > 0).map((c) => (
                    <div key={c.key} className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{c.label}</dt>
                      <dd className="text-right tabular-nums">{cellOf(set.id, l, c)}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

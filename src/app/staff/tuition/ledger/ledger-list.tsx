"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { TuitionStatus } from "@/db/schema";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import type { TuitionLedgerRow } from "@/modules/records/ledger";

const STATUS_BADGE: Record<TuitionStatus, "success" | "warning" | "secondary" | "outline"> = {
  paid: "success",
  partly_paid: "warning",
  unpaid: "secondary",
  no_price: "outline",
};

const enrolmentHref = (r: TuitionLedgerRow) => `/staff/students/${r.studentId}/enrolments/${r.enrolmentId}`;

// Tuition ledger rows (issue #89). Desktop (lg and up): a table whose whole row opens the
// enrolment (payments and schedule); the student's name is a real link, so keyboards and
// screen readers reach it. Below lg: one card per enrolment, itself a link. No page overflow at
// 375 px: cards wrap, and the table scrolls inside its own container if a narrow desktop needs it.
export function LedgerList({
  rows,
  showBranch,
  overdue,
}: {
  rows: TuitionLedgerRow[];
  showBranch: boolean;
  /** Enrolments with something overdue today (issue #118 AC1), by enrolment id. */
  overdue: Record<string, { daysOverdue: number; overdueVnd: number }>;
}) {
  const t = useTranslations("tuitionLedger");
  const router = useRouter();
  const studentName = (r: TuitionLedgerRow) => r.studentName ?? t("unknownStudent");
  const balance = (r: TuitionLedgerRow) =>
    r.balanceVnd === null ? "—" : r.balanceVnd < 0 ? t("balanceCredit", { amount: formatVnd(-r.balanceVnd) }) : formatVnd(r.balanceVnd);
  const nextDueAmount = (r: TuitionLedgerRow) => (r.nextDueDate && r.nextDueVnd !== null ? t("nextDueOpen", { amount: formatVnd(r.nextDueVnd) }) : null);
  const nextDue = (r: TuitionLedgerRow) => (r.nextDueDate ? formatDate(r.nextDueDate) : t("noNextDue"));
  // Overdue replaces the money status while an instalment is past its due date plus the grace
  // period; the days count from the oldest unpaid due date.
  const status = (r: TuitionLedgerRow) => {
    const o = overdue[r.enrolmentId];
    return o ? (
      <Badge variant="destructive" data-testid="ledger-overdue">
        {t("tuitionStatus.overdue")} · {t("overdueDays", { count: o.daysOverdue })}
      </Badge>
    ) : (
      <Badge variant={STATUS_BADGE[r.status]}>{t(`tuitionStatus.${r.status}`)}</Badge>
    );
  };
  return (
    <>
      <div className="hidden lg:block [&_td]:px-2 [&_th]:px-2" data-testid="ledger-table">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.student")}</TableHead>
              <TableHead>{t("columns.course")}</TableHead>
              <TableHead className="text-right">{t("columns.agreedPrice")}</TableHead>
              <TableHead className="text-right">{t("columns.paid")}</TableHead>
              <TableHead className="text-right">{t("columns.balance")}</TableHead>
              <TableHead>{t("columns.statusShort")}</TableHead>
              <TableHead className="whitespace-nowrap">{t("columns.nextDue")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow
                key={r.enrolmentId}
                data-testid="ledger-row"
                className="cursor-pointer"
                onClick={(e) => {
                  // A click on the name link is the link's own.
                  if (!(e.target as HTMLElement).closest("a")) router.push(enrolmentHref(r));
                }}
              >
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
                <TableCell className="text-right whitespace-nowrap tabular-nums">{r.agreedPriceVnd === null ? "—" : formatVnd(r.agreedPriceVnd)}</TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">{formatVnd(r.paidVnd)}</TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums" data-testid="ledger-balance">
                  {balance(r)}
                </TableCell>
                <TableCell>{status(r)}</TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  {nextDue(r)}
                  {nextDueAmount(r) ? <div className="text-xs text-muted-foreground">{nextDueAmount(r)}</div> : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 lg:hidden" data-testid="ledger-cards">
        {rows.map((r) => (
          <li key={r.enrolmentId}>
            <Link
              href={enrolmentHref(r)}
              data-testid="ledger-card"
              className="flex flex-col gap-1 rounded-lg border p-4 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
            >
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0 font-medium break-words text-primary-text">{studentName(r)}</span>
                {status(r)}
              </span>
              <span className="text-sm text-muted-foreground tabular-nums">{r.studentCode ?? ""}</span>
              <span className="text-sm break-words">
                {r.courseName}
                {showBranch && r.branchName ? ` · ${r.branchName}` : ""}
              </span>
              <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted-foreground">{t("columns.agreedPrice")}</dt>
                <dd className="text-right tabular-nums">{r.agreedPriceVnd === null ? "—" : formatVnd(r.agreedPriceVnd)}</dd>
                <dt className="text-muted-foreground">{t("columns.paid")}</dt>
                <dd className="text-right tabular-nums">{formatVnd(r.paidVnd)}</dd>
                <dt className="text-muted-foreground">{r.balanceVnd !== null && r.balanceVnd < 0 ? t("columns.credit") : t("columns.balance")}</dt>
                <dd className="text-right tabular-nums">{r.balanceVnd !== null && r.balanceVnd < 0 ? formatVnd(-r.balanceVnd) : balance(r)}</dd>
                <dt className="text-muted-foreground">{t("columns.nextDue")}</dt>
                <dd className="text-right tabular-nums">
                  {nextDue(r)}
                  {nextDueAmount(r) ? <div className="text-xs text-muted-foreground">{nextDueAmount(r)}</div> : null}
                </dd>
              </dl>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

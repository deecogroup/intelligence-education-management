import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CashFigures, CashRow } from "@/features/finance-reports/cash-model";
import type { CashPauseDetail, CashRefundDetail, CashTransferDetail } from "@/features/finance-reports/cash-service";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";

// Cash collected, refunds, transfers and pauses (issue #167). Four small tables per month and branch
// (cash by method; refunds; transfers; pauses), so none needs a horizontal scroll at 1280 px, each a table from lg up and one card per row below,
// then the drill-down lists. No page overflow at 375 px: cards wrap.
type Col = { key: string; label: string; value: (f: CashFigures) => string };

export function CashTables({ rows, total, currentMonth }: { rows: CashRow[]; total: CashFigures; currentMonth: string }) {
  const t = useTranslations("cashReport");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const rowName = (r: CashRow) => (r.branchId === null ? t("allBranches") : r.branchName);
  const c = (key: string, label: string, value: (f: CashFigures) => string): Col => ({ key, label, value });
  const money = (n: number) => formatVnd(n);
  const sets: { id: string; title: string; intro?: string; cols: Col[] }[] = [
    {
      id: "cash",
      title: t("cashSection.title"),
      cols: [
        c("cash", t("columns.cash"), (f) => money(f.byMethodVnd.cash)),
        c("bankTransfer", t("columns.bankTransfer"), (f) => money(f.byMethodVnd.bank_transfer)),
        c("card", t("columns.card"), (f) => money(f.byMethodVnd.card)),
        c("other", t("columns.other"), (f) => money(f.byMethodVnd.other)),
        c("collected", t("columns.collected"), (f) => money(f.collectedVnd)),
      ],
    },
    {
      id: "refunds",
      title: t("refundSection.title"),
      cols: [
        c("collected", t("columns.collected"), (f) => money(f.collectedVnd)),
        c("refundCount", t("columns.refundCount"), (f) => String(f.refundCount)),
        c("refundAmount", t("columns.refundAmount"), (f) => money(f.refundVnd)),
        c("net", t("columns.net"), (f) => money(f.netVnd)),
      ],
    },
    {
      id: "transfers",
      title: t("transferSection.title"),
      intro: t("transferSection.intro"),
      cols: [
        c("transferOutCount", t("columns.transferOutCount"), (f) => String(f.transferOutCount)),
        c("transferOutAmount", t("columns.transferOutAmount"), (f) => money(f.transferOutVnd)),
        c("transferInCount", t("columns.transferInCount"), (f) => String(f.transferInCount)),
        c("transferInAmount", t("columns.transferInAmount"), (f) => money(f.transferInVnd)),
      ],
    },
    {
      id: "pauses",
      title: t("pauseSection.title"),
      intro: t("pauseSection.intro"),
      cols: [
        c("pausesStarted", t("columns.pausesStarted"), (f) => String(f.pausesStarted)),
        c("pausesEnded", t("columns.pausesEnded"), (f) => String(f.pausesEnded)),
        c("pausesActive", t("columns.pausesActive"), (f) => (f.pausesActive === null ? "–" : String(f.pausesActive))),
      ],
    },
  ];
  return (
    <>
      {sets.map((set) => (
        <section key={set.id} aria-labelledby={`cash-${set.id}-title`} className="flex flex-col gap-3" data-testid={`cash-section-${set.id}`}>
          <h2 id={`cash-${set.id}-title`} className="text-lg font-semibold">
            {set.title}
          </h2>
          {set.intro ? <p className="text-sm text-muted-foreground">{set.intro}</p> : null}
          <div className="hidden text-sm lg:block [&_td]:px-1.5 [&_th]:px-1.5" data-testid={`cash-table-${set.id}`}>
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
                {rows.map((r) => (
                  <TableRow key={`${r.month}-${r.branchId ?? "all"}`} data-testid={`cash-row-${set.id}`} className={r.branchId === null ? "bg-muted/40 font-medium" : undefined}>
                    <TableCell className="min-w-36">
                      <div className="font-medium">{monthText(r.month)}</div>
                      <div className="text-xs text-muted-foreground">{rowName(r)}</div>
                      {r.month === currentMonth ? <div className="text-xs text-muted-foreground">{t("monthOpenNote")}</div> : null}
                    </TableCell>
                    {set.cols.map((c) => (
                      <TableCell key={c.key} className="text-right whitespace-nowrap tabular-nums" data-testid={`cash-cell-${c.key}`}>
                        {c.value(r)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
                <TableRow data-testid={`cash-total-row-${set.id}`}>
                  <TableCell className="font-semibold">{t("cashSection.totalRow")}</TableCell>
                  {set.cols.map((c) => (
                    <TableCell key={c.key} className="text-right font-semibold whitespace-nowrap tabular-nums" data-testid={`cash-total-${c.key}`}>
                      {c.value(total)}
                    </TableCell>
                  ))}
                </TableRow>
              </TableBody>
            </Table>
          </div>
          <ul className="flex flex-col gap-3 lg:hidden" data-testid={`cash-cards-${set.id}`}>
            {[...rows, { ...total, month: "", branchId: null, branchName: "" } as CashRow].map((r) => (
              <li key={`${r.month}-${r.branchId ?? "all"}`} className="min-w-0 rounded-lg border p-3" data-testid={`cash-card-${set.id}`}>
                <div className="font-medium break-words">{r.month === "" ? t("cashSection.totalRow") : t("monthRowName", { month: monthText(r.month), name: rowName(r) })}</div>
                {r.month === currentMonth ? <div className="text-xs text-muted-foreground">{t("monthOpenNote")}</div> : null}
                <dl className="mt-2 grid grid-cols-1 gap-1 text-sm">
                  {set.cols.map((c) => (
                    <div key={c.key} className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{c.label}</dt>
                      <dd className="text-right tabular-nums">{c.value(r)}</dd>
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

type Detail = { id: string; studentId: string; studentName: string; studentCode: string; courseName: string; branchName: string; movedAway: boolean };

/** A drill-down list: a table from lg up, one card per row below. */
function DetailList<R extends Detail>({ id, title, rows, truncated, columns, showBranch }: { id: string; title: string; rows: R[]; truncated: boolean; columns: { key: string; label: string; cell: (r: R) => ReactNode }[]; showBranch: boolean }) {
  const t = useTranslations("cashReport");
  // A student who moved to a branch the user does not hold: name as on leaving, no profile to open.
  const student = (r: R) =>
    r.movedAway ? (
      <span className="font-medium">{r.studentName}</span>
    ) : (
      <Link href={`/staff/students/${r.studentId}`} aria-label={t("details.openStudent", { name: r.studentName })} className="font-medium underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none">
        {r.studentName}
      </Link>
    );
  return (
    <section id={`cash-detail-${id}`} aria-labelledby={`cash-detail-${id}-title`} className="flex scroll-mt-4 flex-col gap-3" data-testid={`cash-detail-${id}`}>
      <h2 id={`cash-detail-${id}-title`} className="text-lg font-semibold">
        {title}
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("details.none")}</p>
      ) : (
        <>
          <div className="hidden lg:block [&_td]:px-2 [&_th]:px-2">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.studentName")}</TableHead>
                  <TableHead>{t("columns.course")}</TableHead>
                  {columns.map((c) => (
                    <TableHead key={c.key}>{c.label}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id} data-testid={`cash-detail-row-${id}`}>
                    <TableCell>
                      {student(r)}
                      <div className="text-xs text-muted-foreground">
                        {showBranch ? t("details.codeBranch", { code: r.studentCode, branch: r.branchName }) : r.studentCode}
                      </div>
                    </TableCell>
                    <TableCell>{r.courseName}</TableCell>
                    {columns.map((c) => (
                      <TableCell key={c.key} className="whitespace-nowrap tabular-nums">
                        {c.cell(r)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="flex flex-col gap-3 lg:hidden">
            {rows.map((r) => (
              <li key={r.id} className="min-w-0 rounded-lg border p-3" data-testid={`cash-detail-card-${id}`}>
                <div className="break-words">{student(r)}</div>
                <div className="text-xs text-muted-foreground break-words">
                  {showBranch
                    ? t("details.codeCourseBranch", { code: r.studentCode, course: r.courseName, branch: r.branchName })
                    : t("details.codeCourse", { code: r.studentCode, course: r.courseName })}
                </div>
                <dl className="mt-2 grid grid-cols-1 gap-1 text-sm">
                  {columns.map((c) => (
                    <div key={c.key} className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{c.label}</dt>
                      <dd className="text-right tabular-nums">{c.cell(r)}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}
      {truncated ? <p className="text-sm text-muted-foreground">{t("details.truncated", { count: rows.length })}</p> : null}
    </section>
  );
}

export function CashDetails({ refunds, transfers, pauses, truncated, showBranch }: { refunds: CashRefundDetail[]; transfers: CashTransferDetail[]; pauses: CashPauseDetail[]; truncated: { refunds: boolean; transfers: boolean; pauses: boolean }; showBranch: boolean }) {
  const t = useTranslations("cashReport");
  return (
    <>
      <DetailList
        id="refunds"
        title={t("details.refundsTitle")}
        rows={refunds}
        truncated={truncated.refunds}
        showBranch={showBranch}
        columns={[
          { key: "paidOn", label: t("columns.paidOn"), cell: (r) => formatDate(r.paidOn) },
          { key: "amount", label: t("columns.amount"), cell: (r) => formatVnd(r.amountVnd) },
          { key: "method", label: t("columns.method"), cell: (r) => (r.method ? t(`methods.${r.method}`) : "–") },
          { key: "effectiveOn", label: t("columns.effectiveOn"), cell: (r) => r.endsEnrolment ? t("details.effectiveOnWithEnd", { date: formatDate(r.effectiveOn) }) : formatDate(r.effectiveOn) },
        ]}
      />
      <DetailList
        id="transfers"
        title={t("details.transfersTitle")}
        rows={transfers}
        truncated={truncated.transfers}
        showBranch={showBranch}
        columns={[
          { key: "transferOn", label: t("columns.transferOn"), cell: (r) => formatDate(r.transferOn) },
          { key: "direction", label: t("columns.direction"), cell: (r) => t(`direction.${r.direction}`) },
          { key: "kind", label: t("columns.kind"), cell: (r) => t(`kind.${r.kind}`) },
          { key: "amount", label: t("columns.amount"), cell: (r) => formatVnd(r.amountVnd) },
        ]}
      />
      <DetailList
        id="pauses"
        title={t("details.pausesTitle")}
        rows={pauses}
        truncated={truncated.pauses}
        showBranch={showBranch}
        columns={[
          { key: "startsOn", label: t("columns.startsOn"), cell: (r) => formatDate(r.startsOn) },
          { key: "endsOn", label: t("columns.endsOn"), cell: (r) => formatDate(r.endsOn) },
        ]}
      />
    </>
  );
}

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CashFigures, CashRow } from "@/features/finance-reports/cash-model";
import type { CashPauseDetail, CashRefundDetail, CashTransferDetail } from "@/features/finance-reports/cash-service";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";

// Cash collected, refunds, transfers and pauses (issue #167). Two tables per month and branch
// (cash and refunds; transfers and pauses), each a table from lg up and one card per row below,
// then the drill-down lists. No page overflow at 375 px: cards wrap.
type Col = { key: string; label: string; value: (f: CashFigures) => string };

export function CashTables({ rows, total }: { rows: CashRow[]; total: CashFigures }) {
  const t = useTranslations("cashReport");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const rowName = (r: CashRow) => (r.branchId === null ? t("allBranches") : r.branchName);
  const sets: { id: string; title: string; intro?: string; cols: Col[] }[] = [
    {
      id: "cash",
      title: t("cashSection.title"),
      cols: [
        { key: "cash", label: t("columns.cash"), value: (f) => formatVnd(f.byMethodVnd.cash) },
        { key: "bankTransfer", label: t("columns.bankTransfer"), value: (f) => formatVnd(f.byMethodVnd.bank_transfer) },
        { key: "card", label: t("columns.card"), value: (f) => formatVnd(f.byMethodVnd.card) },
        { key: "other", label: t("columns.other"), value: (f) => formatVnd(f.byMethodVnd.other) },
        { key: "collected", label: t("columns.collected"), value: (f) => formatVnd(f.collectedVnd) },
        { key: "refundCount", label: t("columns.refundCount"), value: (f) => String(f.refundCount) },
        { key: "refundAmount", label: t("columns.refundAmount"), value: (f) => formatVnd(f.refundVnd) },
        { key: "net", label: t("columns.net"), value: (f) => formatVnd(f.netVnd) },
      ],
    },
    {
      id: "moves",
      title: t("transferSection.title"),
      intro: t("transferSection.intro"),
      cols: [
        { key: "transferOutCount", label: t("columns.transferOutCount"), value: (f) => String(f.transferOutCount) },
        { key: "transferOutAmount", label: t("columns.transferOutAmount"), value: (f) => formatVnd(f.transferOutVnd) },
        { key: "transferInCount", label: t("columns.transferInCount"), value: (f) => String(f.transferInCount) },
        { key: "transferInAmount", label: t("columns.transferInAmount"), value: (f) => formatVnd(f.transferInVnd) },
        { key: "pausesStarted", label: t("columns.pausesStarted"), value: (f) => String(f.pausesStarted) },
        { key: "pausesEnded", label: t("columns.pausesEnded"), value: (f) => String(f.pausesEnded) },
        { key: "pausesActive", label: t("columns.pausesActive"), value: (f) => (f.pausesActive === null ? "–" : String(f.pausesActive)) },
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
          <div className="hidden overflow-x-auto text-sm lg:block [&_td]:px-1.5 [&_th]:px-1.5" data-testid={`cash-table-${set.id}`}>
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
                <div className="font-medium break-words">{r.month === "" ? t("cashSection.totalRow") : `${monthText(r.month)} · ${rowName(r)}`}</div>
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

type Detail = { id: string; studentId: string; studentName: string; studentCode: string; courseName: string; branchName: string };

/** A drill-down list: a table from lg up, one card per row below. */
function DetailList<R extends Detail>({ id, title, rows, truncated, columns, showBranch }: { id: string; title: string; rows: R[]; truncated: boolean; columns: { key: string; label: string; cell: (r: R) => ReactNode }[]; showBranch: boolean }) {
  const t = useTranslations("cashReport");
  const student = (r: R) => (
    <Link href={`/staff/students/${r.studentId}`} aria-label={t("details.openStudent", { name: r.studentName })} className="font-medium underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none">
      {r.studentName}
    </Link>
  );
  return (
    <section aria-labelledby={`cash-detail-${id}-title`} className="flex flex-col gap-3" data-testid={`cash-detail-${id}`}>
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
                        {r.studentCode}
                        {showBranch ? ` · ${r.branchName}` : ""}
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
                  {r.studentCode} · {r.courseName}
                  {showBranch ? ` · ${r.branchName}` : ""}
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
          { key: "effectiveOn", label: t("columns.effectiveOn"), cell: (r) => formatDate(r.effectiveOn) + (r.endsEnrolment ? ` · ${t("details.endsEnrolment")}` : "") },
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

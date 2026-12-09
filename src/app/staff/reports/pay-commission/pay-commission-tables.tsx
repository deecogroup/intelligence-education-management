import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { STACKED_ON_PHONE, Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CommissionCell, PayCell } from "@/features/finance-reports/pay-commission-model";
import { formatVnd } from "@/lib/format/money";

// Pay and commission per month and branch (issue #170). One table per section; below md every row
// is a card (STACKED_ON_PHONE) and each cell carries its own label there, since the header is hidden.
// Provisional amounts sit in their own column with a "Tạm tính" mark and are never added into an
// approved figure.
type Row<C> = { key: string; month: string; branchId: string | null; cell: C };
type Col<C> = { key: string; label: string; right?: boolean; render: (c: C, total: boolean) => ReactNode };

function Section<C>({ id, title, intro, caption, rows, total, cols, monthText, branchName }: { id: string; title: string; intro: string; caption: string; rows: Row<C>[]; total: C; cols: Col<C>[]; monthText: (m: string) => string; branchName: (id: string | null) => string }) {
  const t = useTranslations("payCommissionReport");
  const label = (text: string) => <span className="mr-2 text-xs text-muted-foreground md:hidden">{text}</span>;
  const line = (r: { key: string; title: string; sub?: string; cell: C }, isTotal: boolean) => (
    <TableRow key={r.key} data-testid={`pc-row-${id}`} className={isTotal ? "bg-muted/40 font-medium" : undefined}>
      <TableCell className="min-w-36 whitespace-normal max-md:w-full max-md:font-medium">
        <div className="font-medium">{r.title}</div>
        {r.sub ? <div className="text-xs text-muted-foreground">{r.sub}</div> : null}
      </TableCell>
      {cols.map((c) => (
        <TableCell key={c.key} className={`whitespace-nowrap tabular-nums md:px-2 ${c.right ? "md:text-right" : ""}`} data-testid={`pc-cell-${id}-${c.key}`}>
          {label(c.label)}
          {c.render(r.cell, isTotal)}
        </TableCell>
      ))}
    </TableRow>
  );
  return (
    <section aria-labelledby={`pc-${id}-title`} className="flex flex-col gap-3" data-testid={`pc-section-${id}`}>
      <h2 id={`pc-${id}-title`} className="text-lg font-semibold">
        {title}
      </h2>
      <p className="text-sm text-muted-foreground">{intro}</p>
      <Table className={STACKED_ON_PHONE}>
        <TableCaption className="sr-only">{caption}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead className="h-auto min-w-28 py-2 whitespace-normal">{t("columns.month")}</TableHead>
            {cols.map((c) => (
              <TableHead key={c.key} className={`h-auto py-2 whitespace-normal align-bottom ${c.right ? "text-right" : ""}`}>
                {c.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => line({ key: r.key, title: monthText(r.month), sub: branchName(r.branchId), cell: r.cell }, r.branchId === null))}
          {line({ key: "total", title: t("totalRow"), cell: total }, true)}
        </TableBody>
      </Table>
    </section>
  );
}

type Shared = { months: string[]; branches: { id: string; name: string }[] };

/** Rows month by month: each branch, then (with several branches) the month's total. */
function build<C>(months: string[], branches: Shared["branches"], rows: ({ branchId: string; month: string } & C)[], byMonth: Record<string, C>): Row<C>[] {
  const out: Row<C>[] = [];
  for (const month of months) {
    for (const r of rows.filter((x) => x.month === month)) out.push({ key: `${month}-${r.branchId}`, month, branchId: r.branchId, cell: r });
    if (branches.length > 1) out.push({ key: `${month}-all`, month, branchId: null, cell: byMonth[month] });
  }
  return out;
}

export function PayTable({ months, branches, pay }: Shared & { pay: { rows: ({ branchId: string; month: string } & PayCell)[]; byMonth: Record<string, PayCell>; total: PayCell } }) {
  const t = useTranslations("payCommissionReport");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const names = new Map(branches.map((b) => [b.id, b.name]));
  const branchName = (id: string | null) => (id === null ? t("allBranches") : (names.get(id) ?? ""));
  const cols: Col<PayCell>[] = [
    { key: "approved", label: t("columns.approvedAmount"), right: true, render: (c) => formatVnd(c.approvedVnd) },
    { key: "approvedStatements", label: t("columns.approvedStatements"), right: true, render: (c) => String(c.approvedStatementCount) },
    {
      key: "draft",
      label: t("columns.provisionalDraft"),
      right: true,
      render: (c) => (
        <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
          {c.provisional ? <Badge variant="warning">{t("provisional")}</Badge> : null}
          <span>{formatVnd(c.draftVnd)}</span>
        </span>
      ),
    },
    { key: "draftStatements", label: t("columns.draftStatements"), right: true, render: (c) => String(c.draftStatementCount) },
    {
      key: "unpriced",
      label: t("columns.unpricedLines"),
      right: true,
      render: (c) => (c.unpricedLineCount > 0 ? <Badge variant="warning" data-testid="pc-unpriced">{t("unpriced", { count: c.unpricedLineCount })}</Badge> : <span className="text-muted-foreground">0</span>),
    },
  ];
  return <Section id="pay" title={t("pay.title")} intro={t("pay.intro")} caption={t("pay.title")} rows={build(months, branches, pay.rows, pay.byMonth)} total={pay.total} cols={cols} monthText={monthText} branchName={branchName} />;
}

export function CommissionTable({ months, branches, commission }: Shared & { commission: { rows: ({ branchId: string; month: string } & CommissionCell)[]; byMonth: Record<string, CommissionCell>; total: CommissionCell } }) {
  const t = useTranslations("payCommissionReport");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const names = new Map(branches.map((b) => [b.id, b.name]));
  const branchName = (id: string | null) => (id === null ? t("allBranches") : (names.get(id) ?? ""));
  const mark = (c: CommissionCell, text: string) => (
    <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
      {c.provisional ? <Badge variant="warning">{t("provisional")}</Badge> : null}
      <span>{text}</span>
    </span>
  );
  const cols: Col<CommissionCell>[] = [
    { key: "approved", label: t("columns.approvedAmount"), right: true, render: (c) => formatVnd(c.approvedVnd) },
    { key: "approvedStatements", label: t("columns.approvedStatements"), right: true, render: (c) => String(c.approvedStatementCount) },
    { key: "draft", label: t("columns.provisionalDraft"), right: true, render: (c) => formatVnd(c.draftVnd) },
    { key: "unfiled", label: t("columns.provisionalUnfiled"), right: true, render: (c) => formatVnd(c.unfiledVnd) },
    { key: "unfiledLines", label: t("columns.unfiledLines"), right: true, render: (c) => String(c.unfiledLineCount) },
    { key: "provisional", label: t("columns.provisionalTotal"), right: true, render: (c) => mark(c, formatVnd(c.provisionalVnd)) },
  ];
  return <Section id="commission" title={t("commission.title")} intro={t("commission.intro")} caption={t("commission.title")} rows={build(months, branches, commission.rows, commission.byMonth)} total={commission.total} cols={cols} monthText={monthText} branchName={branchName} />;
}

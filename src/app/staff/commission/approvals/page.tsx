import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { listStatementApprovals } from "@/features/commission-statements/service";
import { requireStaff } from "@/lib/auth";
import { formatVnd } from "@/lib/format/money";
import { checkPageAccess } from "@/lib/permissions";

// Owner → Approvals (issue #153 AC2): drafts of months that have ended, oldest first. The owner opens each
// one and approves it from the detail page, after seeing its lines. Everyone else gets the refusal page
// (403, audited) before anything is looked up.
export default function ApprovalsPage() {
  return (
    <Suspense>
      <ApprovalsContent />
    </Suspense>
  );
}

async function ApprovalsContent() {
  const session = await requireStaff();
  const t = await getTranslations("commissionStatements");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("approvals.title")}</h1>;
  if (!(await checkPageAccess(session, "read", "commission_statement_approval"))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const result = await withTenant(session.ctx, (tx) => listStatementApprovals({ tx }, session, {}));
  if (!result.ok) throw new Error(`statement approvals failed: ${result.error.code}`);
  const statements = result.data.statements;
  const monthName = (m: string) => t("monthLabel", { month: m.slice(5), year: m.slice(0, 4) });
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("approvals.intro")}</p>
      <p className="text-sm font-medium" data-testid="approvals-count">
        {t("approvals.count", { count: statements.length })}
      </p>
      {statements.length === 0 ? (
        <EmptyState title={t("approvals.empty.title")} description={t("approvals.empty.description")} />
      ) : (
        <>
          <div className="hidden text-sm lg:block" data-testid="approvals-table">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("list.month")}</TableHead>
                  <TableHead>{t("list.columns.branch")}</TableHead>
                  <TableHead>{t("list.columns.salesperson")}</TableHead>
                  <TableHead className="text-right">{t("list.columns.lines")}</TableHead>
                  <TableHead className="text-right">{t("list.columns.total")}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t("approvals.view")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {statements.map((s) => (
                  <TableRow key={s.id} data-testid="approvals-row">
                    <TableCell className="whitespace-nowrap">{monthName(s.month)}</TableCell>
                    <TableCell>{s.branchName}</TableCell>
                    <TableCell className="font-medium">{s.salesName}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.lineCount}</TableCell>
                    <TableCell className="text-right font-medium whitespace-nowrap tabular-nums">{formatVnd(s.totalVnd)}</TableCell>
                    <TableCell className="text-right">
                      <Link href={`/staff/commission/statements/${s.id}`} className="whitespace-nowrap text-primary underline-offset-4 hover:underline" data-testid="approvals-link">
                        {t("approvals.view")}
                      </Link>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="flex flex-col gap-3 lg:hidden" data-testid="approvals-cards">
            {statements.map((s) => (
              <li key={s.id} className="min-w-0 rounded-lg border p-3" data-testid="approvals-card">
                <div className="font-medium break-words">{s.salesName}</div>
                <div className="text-xs text-muted-foreground">
                  {monthName(s.month)} · {s.branchName}
                </div>
                <div className="mt-2 flex justify-between gap-3 text-sm">
                  <span className="text-muted-foreground">{t("list.columns.total")}</span>
                  <span className="font-semibold tabular-nums">{formatVnd(s.totalVnd)}</span>
                </div>
                <Link href={`/staff/commission/statements/${s.id}`} className="mt-3 inline-flex min-h-touch items-center text-sm text-primary underline-offset-4 hover:underline">
                  {t("approvals.view")}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { percentText } from "@/features/commission-statements/export";
import { getCommissionStatement } from "@/features/commission-statements/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { checkPageAccess } from "@/lib/permissions";
import { StatementStatus } from "../statement-table";
import { StatementActions } from "./statement-actions";

// One commission statement (issue #153): header, totals, tier, the lines (a late line carried over from an
// earlier month is marked), and for a draft the banner "N new lines since the last build" with Rebuild,
// Discard (owner, accountant) and Approve (owner). A statement the viewer may not see (missing, other
// center or branch, a sales user's draft or someone else's) is a 404 with no hint it exists; HR and
// teachers get the refusal page (403, audited).
export default function StatementPage({ params }: PageProps<"/staff/commission/statements/[statementId]">) {
  return (
    <Suspense>
      <StatementContent params={params} />
    </Suspense>
  );
}

async function StatementContent({ params }: Pick<PageProps<"/staff/commission/statements/[statementId]">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("commissionStatements");
  const isSales = session.role === "sales";
  if (!(await checkPageAccess(session, "read", "commission_statements", null, { subjectUserId: isSales ? session.userId : undefined }))) {
    return <ForbiddenState />;
  }
  const id = z.uuid().safeParse((await params).statementId);
  if (!id.success) notFound();
  const [zone, result] = await Promise.all([
    withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId)),
    withTenant(session.ctx, (tx) => getCommissionStatement({ tx }, session, { statementId: id.data })),
  ]);
  if (!result.ok) {
    if (result.error.code === "commission_statement.not_found") notFound();
    throw new Error(`commission statement failed: ${result.error.code}`);
  }
  const s = result.data;
  const month = t("monthLabel", { month: s.month.slice(5), year: s.month.slice(0, 4) });
  const showRules = s.lines.some((l) => l.percentBp !== null || l.fixedVnd !== null);
  const exportHref = (format: "xlsx" | "pdf") => `/api/commission/statements/${s.id}/export?format=${format}`;
  const tierText = (() => {
    if (!s.tier) return t("detail.tier.none");
    const threshold = s.tier.thresholdVnd === null ? "" : formatVnd(s.tier.thresholdVnd);
    if (s.tier.percentBp !== null) return t("detail.tier.percent", { threshold, percent: percentText(s.tier.percentBp) });
    if (s.tier.amountVnd !== null) return t("detail.tier.fixed", { threshold, amount: formatVnd(s.tier.amountVnd) });
    return t("detail.tier.hidden");
  })();
  const fields: [string, React.ReactNode][] = [
    [t("detail.fields.month"), t("monthOption", { month: s.month.slice(5), year: s.month.slice(0, 4) })],
    [t("detail.fields.branch"), s.branchName],
    [t("detail.fields.salesperson"), s.salesName],
    [t("detail.fields.status"), <StatementStatus key="status" status={s.status} />],
    [t("detail.fields.builtAt"), formatDateTime(new Date(s.builtAt), zone)],
    ...(s.approvedAt ? ([[t("detail.fields.approvedAt"), formatDateTime(new Date(s.approvedAt), zone)]] as [string, React.ReactNode][]) : []),
    ...(s.approvedByName ? ([[t("detail.fields.approvedBy"), s.approvedByName]] as [string, React.ReactNode][]) : []),
  ];
  const totals: [string, string, boolean][] = [
    [t("detail.totals.lines"), String(s.lineCount), false],
    [t("detail.totals.revenue"), formatVnd(s.revenueVnd), false],
    [t("detail.totals.linesTotal"), formatVnd(s.linesTotalVnd), false],
    [t("detail.totals.tierBonus"), formatVnd(s.tierBonusVnd), false],
    [t("detail.totals.total"), formatVnd(s.totalVnd), true],
  ];
  const studentName = (l: (typeof s.lines)[number]) => (l.studentMovedAway ? t("detail.moved") : l.studentName);
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      <Link href={`/staff/commission/statements?month=${s.month}`} className="text-sm text-primary underline-offset-4 hover:underline">
        {t("detail.back")}
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("detail.heading", { month: `${s.month.slice(5)}/${s.month.slice(0, 4)}` })}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline">
            <a href={exportHref("xlsx")} data-testid="statement-export-xlsx">
              {t("export.excel")}
            </a>
          </Button>
          <Button asChild variant="outline">
            <a href={exportHref("pdf")} data-testid="statement-export-pdf">
              {t("export.pdf")}
            </a>
          </Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground" data-testid="statement-note">
        {s.status === "draft" ? t("detail.draftNote") : t("detail.lockedNote")}
      </p>
      {s.status === "draft" && s.unfiledSinceBuild > 0 ? (
        <p role="status" className="rounded-md border border-dashed p-3 text-sm" data-testid="statement-new-lines">
          {t("detail.newLines", { count: s.unfiledSinceBuild })}
        </p>
      ) : null}
      <StatementActions
        statementId={s.id}
        version={s.version}
        branchId={s.branchId}
        month={s.month}
        monthText={month}
        lineCount={s.lineCount}
        totalText={formatVnd(s.totalVnd)}
        canRebuild={s.canRebuild}
        canDiscard={s.canDiscard}
        showApprove={s.status === "draft" && session.role === "owner"}
        canApprove={s.canApprove}
      />
      <dl className="grid grid-cols-1 gap-3 rounded-lg border p-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="statement-header">
        {fields.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-sm font-medium break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <section aria-label={t("detail.totals.label")} data-testid="statement-totals">
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {totals.map(([label, value, strong]) => (
            <div key={label} className="min-w-0 rounded-lg border bg-card p-3">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className={`break-words tabular-nums ${strong ? "text-lg font-semibold" : "text-base font-medium"}`} data-testid={strong ? "statement-total" : undefined}>
                {value}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-2 text-sm text-muted-foreground" data-testid="statement-tier">
          {tierText}
        </p>
      </section>
      <section aria-labelledby="statement-lines-title" className="flex flex-col gap-3">
        <h2 id="statement-lines-title" className="text-lg font-semibold">
          {t("detail.lines.title")}
        </h2>
        {s.lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("detail.lines.empty")}</p>
        ) : (
          <>
            <div className="hidden text-sm lg:block" data-testid="statement-lines-table">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("detail.columns.date")}</TableHead>
                    <TableHead>{t("detail.columns.kind")}</TableHead>
                    <TableHead>{t("detail.columns.student")}</TableHead>
                    <TableHead>{t("detail.columns.course")}</TableHead>
                    <TableHead>{t("detail.columns.receipt")}</TableHead>
                    <TableHead>{t("detail.columns.enrolmentKind")}</TableHead>
                    <TableHead className="text-right">{t("detail.columns.base")}</TableHead>
                    {showRules ? <TableHead className="text-right">{t("detail.columns.rate")}</TableHead> : null}
                    {showRules ? <TableHead className="text-right">{t("detail.columns.fixed")}</TableHead> : null}
                    <TableHead className="text-right">{t("detail.columns.amount")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {s.lines.map((l) => (
                    <TableRow key={l.id} data-testid="statement-line">
                      <TableCell className="whitespace-nowrap">
                        {formatDate(l.earnedOn)}
                        {l.carriedOver ? <div className="text-xs text-muted-foreground" data-testid="statement-carried-over">{t("detail.carriedOver")}</div> : null}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{t(`kinds.${l.kind}`)}</TableCell>
                      <TableCell className="font-medium">{studentName(l)}</TableCell>
                      <TableCell>{l.courseName}</TableCell>
                      <TableCell className="whitespace-nowrap">{l.receiptNumber ?? t("detail.none")}</TableCell>
                      <TableCell>{t(`enrolmentKinds.${l.enrolmentKind}`)}</TableCell>
                      <TableCell className="text-right whitespace-nowrap tabular-nums">{formatVnd(l.baseVnd)}</TableCell>
                      {showRules ? <TableCell className="text-right tabular-nums">{l.percentBp === null ? t("detail.none") : t("detail.rate", { percent: percentText(l.percentBp) })}</TableCell> : null}
                      {showRules ? <TableCell className="text-right whitespace-nowrap tabular-nums">{l.fixedVnd === null ? t("detail.none") : formatVnd(l.fixedVnd)}</TableCell> : null}
                      <TableCell className="text-right font-medium whitespace-nowrap tabular-nums">{formatVnd(l.amountVnd)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <ul className="flex flex-col gap-3 lg:hidden" data-testid="statement-lines-cards">
              {s.lines.map((l) => (
                <li key={l.id} className="min-w-0 rounded-lg border p-3" data-testid="statement-line-card">
                  <div className="font-medium break-words">{studentName(l)}</div>
                  <div className="text-xs break-words text-muted-foreground">{l.courseName}</div>
                  <dl className="mt-2 grid grid-cols-1 gap-1 text-sm">
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{t("detail.columns.date")}</dt>
                      <dd className="text-right">{formatDate(l.earnedOn)}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{t("detail.columns.kind")}</dt>
                      <dd className="text-right">{t(`kinds.${l.kind}`)}</dd>
                    </div>
                    {l.carriedOver ? <div className="text-xs text-muted-foreground">{t("detail.carriedOver")}</div> : null}
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{t("detail.columns.receipt")}</dt>
                      <dd className="text-right break-words" data-testid="statement-card-receipt">{l.receiptNumber ?? t("detail.none")}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{t("detail.columns.enrolmentKind")}</dt>
                      <dd className="text-right">{t(`enrolmentKinds.${l.enrolmentKind}`)}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{t("detail.columns.base")}</dt>
                      <dd className="text-right tabular-nums">{formatVnd(l.baseVnd)}</dd>
                    </div>
                    {showRules ? (
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">{t("detail.columns.rate")}</dt>
                        <dd className="text-right tabular-nums" data-testid="statement-card-rate">{l.percentBp === null ? t("detail.none") : t("detail.rate", { percent: percentText(l.percentBp) })}</dd>
                      </div>
                    ) : null}
                    {showRules ? (
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted-foreground">{t("detail.columns.fixed")}</dt>
                        <dd className="text-right tabular-nums">{l.fixedVnd === null ? t("detail.none") : formatVnd(l.fixedVnd)}</dd>
                      </div>
                    ) : null}
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{t("detail.columns.amount")}</dt>
                      <dd className="text-right font-semibold tabular-nums">{formatVnd(l.amountVnd)}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}

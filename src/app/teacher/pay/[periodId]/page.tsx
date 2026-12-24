import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { NotTeacherPayState, NoTeacherProfileState } from "@/components/timetable/teacher-states";
import { Badge } from "@/components/ui/badge";
import { STACKED_ON_PHONE, Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { getOwnTeacherId } from "@/features/pay-rates/service";
import { getMyPayStatement, type MyPayLine } from "@/features/payroll/my-pay";
import { requireStaff } from "@/lib/auth";
import { formatDate, formatDateRange } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { checkPageAccess } from "@/lib/permissions";

// One approved month of the teacher's own pay (issue #143 AC3): the parts by branch with a line per session (day, time,
// class, amount), the bonuses and deductions with their notes, each branch's total and the month's total. A month that
// is not theirs, or is still a draft, is a 404 (the same answer either way). Lines of a branch they no longer work at
// show without day and class (expected). Office roles without a teacher profile are pointed to the payroll screen, as on
// /teacher/pay. Phone-first: the table stacks into cards at 375 px.
export default function TeacherPayPeriodPage({ params }: PageProps<"/teacher/pay/[periodId]">) {
  return (
    <Suspense>
      <TeacherPayPeriod params={params} />
    </Suspense>
  );
}

async function TeacherPayPeriod({ params }: Pick<PageProps<"/teacher/pay/[periodId]">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("myPay");
  const tp = await getTranslations("payroll");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "teacher_pay", undefined, { subjectUserId: session.userId }))) {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).periodId);
  if (!id.success) notFound();
  const data = await withTenant(session.ctx, async (tx) => {
    const teacherId = await getOwnTeacherId(tx, session);
    if (!teacherId) return { kind: session.role === "teacher" ? ("no_profile" as const) : ("not_teacher" as const) };
    const result = await getMyPayStatement({ tx }, session, { periodId: id.data.toLowerCase() });
    if (!result.ok) {
      if (result.error.code === "pay_statement.not_found") return { kind: "not_found" as const };
      throw new Error(`my pay statement failed: ${result.error.code}`);
    }
    return { kind: "ok" as const, statement: result.data };
  });
  if (data.kind === "not_found") notFound();
  if (data.kind !== "ok") {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        {data.kind === "no_profile" ? <NoTeacherProfileState /> : <NotTeacherPayState />}
      </div>
    );
  }
  const s = data.statement;
  const quantityText = (l: MyPayLine) => (l.kind === "adjustment" || l.quantity === null ? "" : l.unit === "per_hour" ? tp("statement.minutes", { count: l.quantity }) : tp("statement.sessionsCount", { count: l.quantity }));
  const rateText = (l: MyPayLine) => (l.rateVnd === null || l.unit === null ? "" : tp(l.unit === "per_hour" ? "statement.perHour" : "statement.perSession", { amount: formatVnd(l.rateVnd) }));
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Link href="/teacher/pay" className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("back")}
        </Link>
        <h1 className="text-xl font-semibold lg:text-2xl" data-testid="my-pay-heading">
          {t("periodTitle", { period: formatDateRange(s.period.startsOn, s.period.endsOn) })}
        </h1>
      </div>
      <p className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border p-3 font-medium">
        <span>{t("total")}</span>
        <span className="text-lg font-semibold tabular-nums" data-testid="my-pay-total">
          {formatVnd(s.totalVnd)}
        </span>
      </p>
      {s.parts.map((part) => (
        <section key={part.statementId} className="flex flex-col gap-3" data-testid="my-pay-part" data-branch-id={part.branchId}>
          <h2 className="text-lg font-semibold">{part.branchName}</h2>
          {part.lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tp("statement.empty")}</p>
          ) : (
            <Table className={STACKED_ON_PHONE}>
              <TableCaption className="sr-only">{t("caption", { branch: part.branchName })}</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>{tp("statement.columns.date")}</TableHead>
                  <TableHead>{tp("statement.columns.time")}</TableHead>
                  <TableHead>{tp("statement.columns.class")}</TableHead>
                  <TableHead className="text-right">{tp("statement.columns.quantity")}</TableHead>
                  <TableHead className="text-right">{tp("statement.columns.rate")}</TableHead>
                  <TableHead className="text-right">{tp("statement.columns.amount")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {part.lines.map((l) => (
                  <TableRow key={l.id} data-testid="my-pay-line" data-kind={l.kind}>
                    {l.kind === "session" ? (
                      <>
                        <TableCell className="whitespace-nowrap max-md:font-medium">{l.sessionDay ? formatDate(l.sessionDay) : t("sessionTaught")}</TableCell>
                        <TableCell className="whitespace-nowrap tabular-nums">{l.startTime && l.endTime ? `${l.startTime}–${l.endTime}` : ""}</TableCell>
                        <TableCell className="min-w-32 whitespace-normal">{l.className}</TableCell>
                      </>
                    ) : (
                      <TableCell className="whitespace-normal max-md:w-full max-md:font-medium" colSpan={3}>
                        <Badge variant={l.adjustmentKind === "deduction" ? "warning" : "success"} data-testid="my-pay-adjustment-kind">
                          {tp(`adjust.kinds.${l.adjustmentKind ?? "bonus"}` as never)}
                        </Badge>
                        {l.note ? <span className="ml-2" data-testid="my-pay-note">{l.note}</span> : null}
                      </TableCell>
                    )}
                    <TableCell className="whitespace-nowrap text-right tabular-nums">{quantityText(l)}</TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">{rateText(l)}</TableCell>
                    <TableCell className="whitespace-nowrap text-right font-medium tabular-nums" data-testid="my-pay-line-amount">
                      {formatVnd(l.amountVnd)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p className="flex flex-wrap items-baseline justify-between gap-2 text-sm font-medium">
            <span>{tp("statement.branchTotal")}</span>
            <span className="tabular-nums" data-testid="my-pay-part-total">
              {formatVnd(part.totalVnd)}
            </span>
          </p>
        </section>
      ))}
    </div>
  );
}

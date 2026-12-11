import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { listPayTeachers } from "@/features/pay-rates/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess, getBranchScope } from "@/lib/permissions";

// Payroll → Teacher pay rates (issue #306, defaults rows 13 and 64): the teacher list for the roles that read teacher
// pay but not teacher profiles (the accountant above all). Each row is a teacher's name, the branches the viewer reads
// pay at, and a link to that teacher's pay rates. No profile data and no pay figures here. Owner, accountants, HR and
// branch managers (their branches); sales and teachers get the refusal page (403, audited). No page-view audit entry:
// it lists staff names only, like the teacher list (no minors' data, no money).
export default function PayRatesTeachersPage() {
  return (
    <Suspense>
      <PayRatesTeachers />
    </Suspense>
  );
}

async function PayRatesTeachers() {
  const session = await requireStaff();
  const t = await getTranslations("payRatesList");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "teacher_pay"))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const teachers = await withTenant(session.ctx, (tx) => listPayTeachers({ tx }, session, scope.branchIds));
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      {heading}
      <p className="max-w-prose text-sm text-muted-foreground">{t("intro")}</p>
      {teachers.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.body")} />
      ) : (
        <>
          <Table className="hidden md:table">
            <TableCaption className="sr-only">{t("caption")}</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>{t("name")}</TableHead>
                <TableHead>{t("branches")}</TableHead>
                <TableHead>
                  <span className="sr-only">{t("open")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {teachers.map((x) => (
                <TableRow key={x.id} data-teacher={x.fullName}>
                  <TableCell className="font-medium">{x.fullName}</TableCell>
                  <TableCell>{x.branchNames.join(", ") || t("notSet")}</TableCell>
                  <TableCell className="text-right">
                    <Button asChild variant="outline" size="sm">
                      <Link href={`/staff/teachers/${x.id}/pay-rates`} aria-label={t("openLabel", { name: x.fullName })}>
                        {t("open")}
                      </Link>
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <ul className="flex flex-col gap-3 md:hidden" aria-label={t("caption")}>
            {teachers.map((x) => (
              <li key={x.id} className="flex flex-col gap-1 rounded-md border p-3 text-sm" data-teacher-card={x.fullName}>
                <span className="font-medium">{x.fullName}</span>
                <span className="text-muted-foreground">{t("card.branches", { branches: x.branchNames.join(", ") || t("notSet") })}</span>
                <Button asChild variant="outline" size="sm" className="mt-1 min-h-touch min-w-touch self-start">
                  <Link href={`/staff/teachers/${x.id}/pay-rates`} aria-label={t("openLabel", { name: x.fullName })}>
                    {t("open")}
                  </Link>
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

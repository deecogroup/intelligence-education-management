import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { listPayRates } from "@/features/pay-rates/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { auditForbidden, can, checkPageAccess, isForbiddenError } from "@/lib/permissions";
import { PayRatesView } from "./pay-rates-view";

// Teacher profile → Pay rates (issue #141, defaults rows 13 and 64). The owner, accountants and HR of a
// branch add, correct and delete rates; branch managers read their branches' rates; a teacher reads their
// own (another teacher's is refused, 403 audited); sales are refused. A teacher not at the user's branches
// is a 404. Desktop-first office screen, usable at 375 px.
export default function TeacherPayRatesPage({ params }: PageProps<"/staff/teachers/[teacherId]/pay-rates">) {
  return (
    <Suspense>
      <PayRates params={params} />
    </Suspense>
  );
}

async function PayRates({ params }: Pick<PageProps<"/staff/teachers/[teacherId]/pay-rates">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("payRates");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const forbidden = (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      {heading}
      <ForbiddenState />
    </div>
  );
  // A teacher passes with their own id here; the service decides whose rates these are.
  if (!(await checkPageAccess(session, "read", "teacher_pay", undefined, { subjectUserId: session.userId }))) return forbidden;
  const id = z.uuid().safeParse((await params).teacherId);
  if (!id.success) notFound();
  let result;
  try {
    result = await withTenant(session.ctx, (tx) => listPayRates({ tx }, session, { teacherId: id.data.toLowerCase() }));
  } catch (e) {
    if (!isForbiddenError(e)) throw e;
    await auditForbidden(e, auditRequestFromHeaders(await headers()));
    return forbidden;
  }
  if (!result.ok) notFound();
  const screen = result.data;
  // Roles that cannot open the teacher list (the accountant) go back to the pay list (issue #306).
  const backToList = can(session, "read", "teachers");
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href={backToList ? "/staff/teachers" : "/staff/payroll/rates"} className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t(backToList ? "back" : "backToPayList")}
        </Link>
        {heading}
        <p className="font-medium" data-testid="pay-rates-teacher">
          {t("teacher", { name: screen.teacher.fullName })}
        </p>
        <p className="text-sm text-muted-foreground">{screen.canEdit ? t("intro") : session.role === "teacher" ? t("introOwn") : t("introReadOnly")}</p>
      </div>
      <PayRatesView screen={screen} />
    </div>
  );
}

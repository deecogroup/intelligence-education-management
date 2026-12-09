import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { listPayrollPeriods } from "@/features/payroll/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { OpenPeriodDialog } from "./period-form";
import { PeriodList } from "./period-list";

// Payroll → periods (issue #142, defaults row 13). The owner, accountants and HR open, calculate and delete periods;
// branch managers read the counts of their branches; teachers and sales get the refusal page (403, audited) before
// anything is looked up. Desktop-first office screen, usable at 375 px.
export default function PayrollPage() {
  return (
    <Suspense>
      <PayrollContent />
    </Suspense>
  );
}

async function PayrollContent() {
  const session = await requireStaff();
  const t = await getTranslations("payroll");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "teacher_pay"))) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const result = await withTenant(session.ctx, (tx) => listPayrollPeriods({ tx }, session));
  if (!result.ok) throw new Error(`payroll periods failed: ${result.error.code}`);
  const screen = result.data;
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        {screen.canEdit && <OpenPeriodDialog proposed={screen.proposed} />}
      </div>
      <p className="max-w-prose text-sm text-muted-foreground">{screen.canEdit ? t("intro") : t("introReadOnly")}</p>
      {screen.periods.length === 0 ? (
        <EmptyState title={t("periods.emptyTitle")} description={screen.canEdit ? t("periods.emptyBody") : t("periods.emptyReadOnly")} />
      ) : (
        <PeriodList periods={screen.periods} />
      )}
    </div>
  );
}

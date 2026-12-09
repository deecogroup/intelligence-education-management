import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { requireStaff } from "@/lib/auth";
import { checkCommissionRulesPage } from "@/features/commission-rules/page-access";
import { listCommissionRules } from "@/features/commission-rules/service";
import { CommissionRulesView } from "./commission-rules-view";

// Settings → Commission rules (issue #151, defaults rows 9, 36, 144, 145). The owner adds, ends and
// deletes rules; accountants and branch managers read the rules of their branches; sales only when the
// center allows it; HR and teachers are refused. Desktop-first, usable at 375 px.
export default function CommissionRulesPage() {
  return (
    <Suspense>
      <CommissionRulesPageContent />
    </Suspense>
  );
}

async function CommissionRulesPageContent() {
  const session = await requireStaff();
  const t = await getTranslations("commissionRules");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkCommissionRulesPage(session))) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const result = await withTenant(session.ctx, (tx) => listCommissionRules({ tx }, session, { includeEnded: true }));
  if (!result.ok) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const screen = result.data;
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{screen.canEdit ? t("intro") : t("introReadOnly")}</p>
      <CommissionRulesView screen={screen} />
    </div>
  );
}

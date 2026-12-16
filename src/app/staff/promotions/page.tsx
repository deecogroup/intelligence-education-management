import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { listPromotions } from "@/features/promotions/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { referralsEnabled } from "@/features/referrals/flag";
import { vouchersEnabled } from "@/features/vouchers/flag";
import { PromotionsTabs } from "./promotions-tabs";
import { PromotionsView } from "./promotions-view";

// Promotions: list and form (issue #110, defaults rows 36, 56, 126, 191). The owner creates, edits,
// activates and withdraws; branch managers draft for their own branches; accountants read; sales see only
// what can be applied today; HR and teachers are refused (403, audited). Desktop-first, usable at 375 px.
export default function PromotionsPage() {
  return (
    <Suspense>
      <PromotionsPageContent />
    </Suspense>
  );
}

async function PromotionsPageContent() {
  const session = await requireStaff();
  const t = await getTranslations("promotions");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const refused = (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <ForbiddenState />
    </div>
  );
  if (!(await checkPageAccess(session, "read", "promotions"))) return refused;
  const result = await withTenant(session.ctx, (tx) => listPromotions({ tx }, session, {}));
  if (!result.ok) return refused;
  const screen = result.data;
  const intro = screen.role === "owner" ? t("intro") : screen.role === "branch_manager" ? t("introManager") : screen.role === "accountant" ? t("introAccountant") : t("introReadOnly");
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      {(vouchersEnabled() || referralsEnabled()) && <PromotionsTabs current="promotions" />}
      <p className="text-sm text-muted-foreground">{intro}</p>
      <PromotionsView screen={screen} />
    </div>
  );
}

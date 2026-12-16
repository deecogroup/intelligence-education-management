import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { vouchersEnabled } from "@/features/vouchers/flag";
import { listVouchers } from "@/features/vouchers/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { PromotionsTabs } from "../promotions-tabs";
import { VouchersView } from "./vouchers-view";

// Promotions > Vouchers (issue #148, defaults rows 36, 142): the owner creates codes (one or many, with a
// value, a required expiry and a usage limit) and withdraws them; the owner, branch managers, accountants and
// sales of the branch read them with used / limit and state; HR and teachers are refused (403, audited).
// Behind FEATURE_VOUCHERS (off: not found). Desktop-first, usable at 375 px.
export default function VouchersPage() {
  return (
    <Suspense>
      <VouchersPageContent />
    </Suspense>
  );
}

async function VouchersPageContent() {
  // requireStaff reads the request first, so the flag (a runtime value) is never read while building.
  const session = await requireStaff();
  if (!vouchersEnabled()) notFound();
  const t = await getTranslations("vouchers");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const refused = (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <ForbiddenState />
    </div>
  );
  if (!(await checkPageAccess(session, "read", "promotions"))) return refused;
  const result = await withTenant(session.ctx, (tx) => listVouchers({ tx }, session, {}));
  if (!result.ok) return refused;
  const screen = result.data;
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <PromotionsTabs current="vouchers" />
      <p className="text-sm text-muted-foreground">{screen.canCreate ? t("intro") : t("introReadOnly")}</p>
      <VouchersView screen={screen} />
    </div>
  );
}

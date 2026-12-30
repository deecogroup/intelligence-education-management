import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { supportAccessEnabled } from "@/features/support-access/center/flag";
import { listSupportAccess } from "@/features/support-access/center/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";
import { SupportAccessView } from "./support-access-view";

// Settings → support access (#185, ADR 0027 §9; approved demo /design/185/owner-*). Owner only: every other
// role gets the refusal (403, audited) before anything is read. Behind FEATURE_SUPPORT_ACCESS. Phone first.
export default function SupportAccessPage() {
  return (
    <Suspense>
      <SupportAccessPageContent />
    </Suspense>
  );
}

async function SupportAccessPageContent() {
  const session = await requireStaff();
  if (!supportAccessEnabled()) notFound();
  const t = await getTranslations("supportAccess");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "settings"))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const { items, timeZone } = await withTenant(session.ctx, async (tx) => {
    const { timeZone } = await tenantToday({ tx }, session.ctx.tenantId);
    return { timeZone, items: await listSupportAccess(tx, session) };
  });
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <SupportAccessView items={items} timeZone={timeZone} />
    </div>
  );
}

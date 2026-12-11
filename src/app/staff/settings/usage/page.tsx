import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { getUsageSummary } from "@/features/usage/summary";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";
import { UsageView } from "./usage-view";

// Settings → Usage (issue #182, architecture.md §4 "Migrated: active-student usage counts"). Owner only:
// every other role gets the refusal (403, permission.denied audited) before anything is read. The
// counts are the usage job's (daily); this screen only reads them. Phone first: cards and chart stack.
export default function UsagePage() {
  return (
    <Suspense>
      <UsagePageContent />
    </Suspense>
  );
}

async function UsagePageContent() {
  const session = await requireStaff();
  const t = await getTranslations("usage");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "usage"))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const { summary, timeZone } = await withTenant(session.ctx, async (tx) => {
    const { timeZone } = await tenantToday({ tx }, session.ctx.tenantId);
    return { summary: await getUsageSummary(tx, session.ctx), timeZone };
  });
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <UsageView summary={summary} timeZone={timeZone} />
    </div>
  );
}

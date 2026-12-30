import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { weeklySummaryEnabled } from "@/features/weekly-summary/flag";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { listWeeklySummarySettings } from "@/lib/settings";
import { CenterRulesView } from "../rules/center-rules-view";

// Settings → Báo cáo tuần (issue #162, ADR 0023, behind FEATURE_WEEKLY_SUMMARY): on or off, weekday, time and channel (email
// only for now). The owner only (write weekly_summary); saves through the Center rules save. The screen and the email
// text wait for the owner's OK on the clickable demo before the flag is switched on.
export default function WeeklySummarySettingsPage() {
  return (
    <Suspense>
      <WeeklySummarySettingsContent />
    </Suspense>
  );
}

async function WeeklySummarySettingsContent() {
  // requireStaff reads the request first, so the flag (a runtime value) is never read while building.
  const session = await requireStaff();
  if (!weeklySummaryEnabled()) notFound();
  const t = await getTranslations("weeklySummary");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "write", "weekly_summary"))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const view = await withTenant(session.ctx, (tx) => listWeeklySummarySettings(tx, session));
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <p className="text-sm text-muted-foreground">{t("hint")}</p>
      <CenterRulesView view={view} tuitionReminders={false} hideGroupNav />
    </div>
  );
}

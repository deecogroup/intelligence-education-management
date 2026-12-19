import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { ownerAlertsEnabled } from "@/features/owner-alerts/flag";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { listOwnerAlertSettings } from "@/lib/settings";
import { CenterRulesView } from "../rules/center-rules-view";

// Settings → Cảnh báo (issue #161, ADR 0019, behind FEATURE_OWNER_ALERTS): one switch per alert with its thresholds,
// plus "Kế toán xem được cảnh báo". The owner only (write owner_alerts); saves through the Center rules save.
export default function OwnerAlertSettingsPage() {
  return (
    <Suspense>
      <OwnerAlertSettingsContent />
    </Suspense>
  );
}

async function OwnerAlertSettingsContent() {
  // requireStaff reads the request first, so the flag (a runtime value) is never read while building.
  const session = await requireStaff();
  if (!ownerAlertsEnabled()) notFound();
  const t = await getTranslations("ownerAlerts");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "write", "owner_alerts"))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const view = await withTenant(session.ctx, (tx) => listOwnerAlertSettings(tx, session));
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <p className="text-sm text-muted-foreground">{t("hint")}</p>
      <CenterRulesView view={view} tuitionReminders={false} hideGroupNav />
    </div>
  );
}

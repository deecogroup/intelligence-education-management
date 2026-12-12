import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { listCenterRules, readTuitionRemindersEnabled } from "@/lib/settings";
import { CenterRulesView } from "./center-rules-view";

// Settings → Center rules (issue #78, ADR 0013). Every rule that has a default, grouped, with its
// current value and whether it is still the default. Desktop-first, usable at 375 px. The owner
// edits; branch managers read the same screen without save buttons; other roles are refused.
export default function CenterRulesPage() {
  return (
    <Suspense>
      <CenterRulesPageContent />
    </Suspense>
  );
}

async function CenterRulesPageContent() {
  const session = await requireStaff();
  const t = await getTranslations("centerRules");
  const heading = (
    <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
  );
  if (!(await checkPageAccess(session, "read", "center_rules"))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const { view, tuitionReminders } = await withTenant(session.ctx, async (tx) => ({
    view: await listCenterRules(tx, session),
    tuitionReminders: await readTuitionRemindersEnabled(tx),
  }));
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">
        {view.editable ? t("intro") : t("introReadOnly")}
      </p>
      <CenterRulesView view={view} tuitionReminders={tuitionReminders} />
    </div>
  );
}

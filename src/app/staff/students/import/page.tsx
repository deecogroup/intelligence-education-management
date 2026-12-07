import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { importWizardEnabled } from "@/features/import/runtime";
import { requireStaff } from "@/lib/auth";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { ImportWizard } from "./import-wizard";

// Office staff screen (desktop-first, works at 375 px). Behind FEATURE_IMPORT_WIZARD.
// Owner, branch managers and sales, for their own branches (issue #6); others see a refusal.
export default function ImportPage() {
  return (
    <Suspense>
      <ImportPageContent />
    </Suspense>
  );
}

async function ImportPageContent() {
  const session = await requireStaff();
  if (!importWizardEnabled()) notFound();
  const t = await getTranslations("import");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "write", "import"))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const allowed = new Set(allowedBranchIdsFor(session, "write", "import"));
  const [all, scope] = await Promise.all([listAllowedBranches(session), getBranchScope()]);
  const branches = all.filter((b) => allowed.has(b.id));
  // Start on the branch chosen in the switcher, when one is chosen and allowed here.
  const defaultBranchId = scope.selected && allowed.has(scope.selected) ? scope.selected : undefined;
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <ImportWizard branches={branches} defaultBranchId={defaultBranchId} />
    </div>
  );
}

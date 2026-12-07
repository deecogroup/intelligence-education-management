import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { branchNames, importBranches, importWizardEnabled } from "@/features/import/runtime";
import { requireStaff } from "@/lib/auth";
import { ImportWizard } from "./import-wizard";

// Office staff screen (desktop-first, works at 375 px). Behind FEATURE_IMPORT_WIZARD.
export default function ImportPage() {
  return (
    <Suspense>
      <ImportPageContent />
    </Suspense>
  );
}

async function ImportPageContent() {
  await connection(); // the feature flag is read at request time
  if (!importWizardEnabled()) notFound();
  const session = await requireStaff();
  const [branches, names] = await Promise.all([importBranches(session.ctx), branchNames(session.ctx)]);
  const t = await getTranslations("import");
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
      <ImportWizard branches={branches} branchNames={names} />
    </div>
  );
}

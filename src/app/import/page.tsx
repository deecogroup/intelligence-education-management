import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { DEMO_BRANCHES, importWizardEnabled } from "@/features/import/runtime";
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
  const t = await getTranslations("import");
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 p-4 sm:p-6">
      <h1 className="text-2xl font-semibold">{t("title")}</h1>
      <ImportWizard branches={DEMO_BRANCHES.map((b) => ({ id: b.id, name: b.name }))} />
    </main>
  );
}

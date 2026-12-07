import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { importBranches, importStaffContext } from "@/features/import/runtime";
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
  const ctx = await importStaffContext(await headers());
  if (!ctx) notFound();
  const branches = await importBranches(ctx);
  const t = await getTranslations("import");
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
      <ImportWizard branches={branches} />
    </div>
  );
}

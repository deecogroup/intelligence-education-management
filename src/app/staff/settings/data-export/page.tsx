import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { listDataExports } from "@/features/data-export/service";
import { DATA_EXPORT_TTL_HOURS } from "@/db/schema";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";
import { DataExportView } from "./data-export-view";

// Settings → Data export (issue #181, ADR 0018). Owner only: every other role gets the refusal (403,
// permission.denied audited) before anything is read. Desktop-first (a table), cards at phone width.
export default function DataExportPage() {
  return (
    <Suspense>
      <DataExportPageContent />
    </Suspense>
  );
}

async function DataExportPageContent() {
  const session = await requireStaff();
  const t = await getTranslations("dataExport");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const refused = (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      {heading}
      <ForbiddenState />
    </div>
  );
  if (!(await checkPageAccess(session, "read", "data_export"))) return refused;
  const data = await withTenant(session.ctx, async (tx) => {
    const { timeZone } = await tenantToday({ tx }, session.ctx.tenantId);
    return { timeZone, result: await listDataExports({ tx }, session) };
  });
  if (!data.result.ok) return refused;
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <DataExportView exports={data.result.data} timeZone={data.timeZone} hours={DATA_EXPORT_TTL_HOURS} />
    </div>
  );
}

import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import type { ImportKind } from "@/db/schema";
import { importHref } from "@/features/import/link";
import { importLinkKindsFor } from "@/features/import/runtime";
import type { StaffSession } from "@/lib/auth";

/**
 * "Nhập từ Excel" in the header of a list (#646): opens the wizard with the list's kind chosen. Shown only when the
 * role may import that kind and FEATURE_IMPORT_WIZARD is on; the wizard page and the routes check the rights again.
 */
export async function ImportLinkButton({ session, kind }: { session: StaffSession; kind: ImportKind }) {
  if (!(await importLinkKindsFor(session)).includes(kind)) return null;
  const t = await getTranslations("import");
  return (
    <Button asChild variant="outline">
      <Link href={importHref(kind)}>{t("open")}</Link>
    </Button>
  );
}

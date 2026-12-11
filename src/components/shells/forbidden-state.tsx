import { getTranslations } from "next-intl/server";
import { ErrorState } from "@/components/ui/error-state";

/** Shown instead of a page the user's role or branch does not allow (issue #6). */
export async function ForbiddenState() {
  const t = await getTranslations();
  return <ErrorState title={t("shell.forbidden.title")} description={t("errors.auth.forbidden")} />;
}

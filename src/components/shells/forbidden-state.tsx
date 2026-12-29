import { getTranslations } from "next-intl/server";
import { ErrorState } from "@/components/ui/error-state";

/**
 * Shown instead of a page the user's role or branch does not allow (issue #6). `hint` is an optional second sentence for a
 * refusal the user can fix by asking someone (a tenant setting that leaves their role out).
 */
export async function ForbiddenState({ hint }: { hint?: string } = {}) {
  const t = await getTranslations();
  const description = t("errors.auth.forbidden");
  return <ErrorState title={t("shell.forbidden.title")} description={hint ? `${description} ${hint}` : description} />;
}

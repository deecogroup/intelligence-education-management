import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { EmptyState } from "@/components/ui/empty-state";
import { NAV, type ShellKind } from "./nav-config";

/**
 * Placeholder for a navigation section whose feature has not shipped yet,
 * so every menu item opens a page instead of a 404.
 */
export async function SectionPlaceholder({ shell, segment }: { shell: ShellKind; segment: string }) {
  const item = NAV[shell].find((i) => i.segment === segment);
  if (!item) notFound();
  const t = await getTranslations("shell");
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold lg:text-2xl">{t(`${shell}.nav.${item.labelKey}`)}</h1>
      <EmptyState title={t("comingSoon.title")} description={t("comingSoon.description")} />
    </div>
  );
}

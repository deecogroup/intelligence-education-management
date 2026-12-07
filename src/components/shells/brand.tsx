import { GraduationCapIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { ResolvedTheme } from "@/lib/theme/tenant-theme";
import { cn } from "@/lib/utils";

/** Tenant logo and name; falls back to an icon and the app name. */
export async function Brand({ theme, className }: { theme: ResolvedTheme; className?: string }) {
  const t = await getTranslations();
  const name = theme.name ?? t("app.name");
  return (
    <span className={cn("flex min-w-0 items-center gap-2", className)}>
      {theme.logoUrl ? (
        // Tenant logos come from arbitrary https hosts; next/image would need each host configured.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={theme.logoUrl}
          alt={t("shell.logoAlt", { name })}
          className="size-8 shrink-0 rounded-md object-contain"
          data-testid="tenant-logo"
        />
      ) : (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary-foreground/15">
          <GraduationCapIcon className="size-5" aria-hidden />
        </span>
      )}
      <span className="truncate text-base font-semibold">{name}</span>
    </span>
  );
}

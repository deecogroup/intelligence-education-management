"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { isActive, NAV, navHref, type ShellKind } from "./nav-config";

/** Vertical navigation: staff sidebar on desktop and the menu sheet on phones. */
export function SideNav({ onNavigate, hiddenSegments = [] }: { onNavigate?: () => void; hiddenSegments?: readonly string[] }) {
  const pathname = usePathname();
  const t = useTranslations("shell");
  return (
    <nav aria-label={t("mainNav")}>
      <ul className="flex flex-col gap-0.5">
        {NAV.staff.filter((i) => !hiddenSegments.includes(i.segment)).map(({ segment, target, labelKey, icon: Icon }) => {
          const active = isActive(pathname, "staff", target ?? segment);
          return (
            <li key={labelKey}>
              <Link
                href={navHref("staff", target ?? segment)}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-touch items-center gap-3 rounded-md px-3 text-base font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground lg:min-h-10 lg:text-sm",
                  active && "bg-accent text-accent-foreground",
                )}
              >
                <Icon className="size-5 shrink-0 lg:size-4" aria-hidden />
                {t(`staff.nav.${labelKey}`)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** Phone-first bottom navigation for the teacher and portal shells. */
export function BottomNav({ shell, hiddenSegments = [] }: { shell: Exclude<ShellKind, "staff">; hiddenSegments?: readonly string[] }) {
  const pathname = usePathname();
  const t = useTranslations("shell");
  const items = NAV[shell].filter((i) => !hiddenSegments.includes(i.segment));
  return (
    <nav aria-label={t("mainNav")} className="fixed inset-x-0 bottom-0 z-40 border-t bg-background pb-[env(safe-area-inset-bottom)]">
      <ul className={cn("mx-auto grid max-w-2xl", items.length >= 5 ? "grid-cols-5" : items.length === 3 ? "grid-cols-3" : "grid-cols-4")}>
        {items.map(({ segment, labelKey, icon: Icon }) => {
          const active = isActive(pathname, shell, segment);
          return (
            <li key={labelKey}>
              <Link
                href={navHref(shell, segment)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-14 flex-col items-center justify-center gap-0.5 px-0.5 py-1 text-[11px] leading-tight min-[375px]:px-1 min-[375px]:text-xs font-medium text-muted-foreground",
                  active && "text-primary-text",
                )}
              >
                <Icon className="size-6" aria-hidden />
                <span className="line-clamp-2 text-center">{t(`${shell}.nav.${labelKey}`)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

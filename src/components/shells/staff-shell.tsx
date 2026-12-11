import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { TenantThemeStyle } from "@/components/theme/tenant-theme-scope";
import { Toaster } from "@/components/ui/toaster";
import type { ResolvedTheme } from "@/lib/theme/tenant-theme";
import { Brand } from "./brand";
import { MobileNav } from "./mobile-nav";
import { SideNav } from "./nav";
import { SkipLink } from "./skip-link";
import { UserMenu } from "./user-menu";

/**
 * Desktop-first shell for office staff: header, sidebar with branch switcher, user menu.
 * `branchSwitcher` is null for users with a single branch (issue #6): no switcher is shown.
 */
export async function StaffShell({
  theme,
  branchSwitcher = null,
  userMenu = <UserMenu />,
  hiddenSegments,
  children,
}: {
  theme: ResolvedTheme;
  branchSwitcher?: ReactNode;
  userMenu?: ReactNode;
  /** Navigation items the user may not use (their permission is missing): left out of the menu. */
  hiddenSegments?: readonly string[];
  children: ReactNode;
}) {
  const t = await getTranslations("shell");
  return (
    <div className="flex min-h-dvh flex-col print:block print:min-h-0" data-shell="staff">
      <TenantThemeStyle theme={theme} />
      <SkipLink />
      <header className="sticky top-0 z-40 flex print:hidden h-14 items-center gap-2 bg-primary px-2 text-primary-foreground lg:px-4">
        <MobileNav hiddenSegments={hiddenSegments} branchSwitcher={branchSwitcher ? <div className="mb-3">{branchSwitcher}</div> : null} />
        <Brand theme={theme} className="flex-1" />
        {userMenu}
      </header>
      <div className="flex flex-1">
        <aside
          data-testid="staff-sidebar"
          className="sticky top-14 hidden h-[calc(100dvh-3.5rem)] w-64 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-muted/40 p-3 lg:flex print:hidden"
        >
          {branchSwitcher ? (
            <div data-testid="branch-switcher" aria-label={t("branch.label")} role="group">
              {branchSwitcher}
            </div>
          ) : null}
          <SideNav hiddenSegments={hiddenSegments} />
        </aside>
        <main id="main" className="min-w-0 flex-1 p-4 lg:p-6 print:p-0">
          {children}
        </main>
      </div>
      <Toaster />
    </div>
  );
}

import type { ReactNode } from "react";
import { TenantThemeStyle } from "@/components/theme/tenant-theme-scope";
import { Toaster } from "@/components/ui/toaster";
import type { ResolvedTheme } from "@/lib/theme/tenant-theme";
import { Brand } from "./brand";
import { BottomNav } from "./nav";
import { SkipLink } from "./skip-link";

/**
 * Phone-first shell with a bottom navigation, for teachers and the
 * parent/student portal. One column; works inside Zalo's in-app browser.
 */
export function MobileShell({
  shell,
  theme,
  headerEnd,
  hiddenNavSegments,
  children,
}: {
  shell: "teacher" | "portal";
  theme: ResolvedTheme;
  /** Right side of the header: user menu, or the portal's child switcher. */
  headerEnd?: ReactNode;
  /** Navigation entries not shown to this user (the portal's payments for a student, #132). */
  hiddenNavSegments?: readonly string[];
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col" data-shell={shell}>
      <TenantThemeStyle theme={theme} />
      <SkipLink />
      <header className="sticky top-0 z-40 bg-primary text-primary-foreground">
        <div className="mx-auto flex h-14 max-w-2xl items-center gap-2 px-3">
          <Brand theme={theme} className="flex-1" />
          {headerEnd}
        </div>
      </header>
      {/* Bottom padding keeps content clear of the fixed bottom navigation (at most ~4 rem tall)
          and of the phone's safe area below it. */}
      <main id="main" className="mx-auto w-full max-w-2xl flex-1 p-4 pb-[calc(6rem+env(safe-area-inset-bottom))]">
        {children}
      </main>
      <BottomNav shell={shell} hiddenSegments={hiddenNavSegments} />
      <Toaster />
    </div>
  );
}

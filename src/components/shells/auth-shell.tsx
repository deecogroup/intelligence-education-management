import type { ReactNode } from "react";
import { TenantThemeStyle } from "@/components/theme/tenant-theme-scope";
import { Toaster } from "@/components/ui/toaster";
import type { ResolvedTheme } from "@/lib/theme/tenant-theme";
import { Brand } from "./brand";

/** Branded, centered layout for sign-in and other pages before login. */
export function AuthShell({ theme, children }: { theme: ResolvedTheme; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-muted" data-shell="auth">
      <TenantThemeStyle theme={theme} />
      <header className="bg-primary text-primary-foreground">
        <div className="mx-auto flex h-14 max-w-md items-center px-4">
          <Brand theme={theme} />
        </div>
      </header>
      <main id="main" className="flex flex-1 items-start justify-center px-4 py-8 sm:items-center">
        <div className="w-full max-w-md">{children}</div>
      </main>
      <Toaster />
    </div>
  );
}

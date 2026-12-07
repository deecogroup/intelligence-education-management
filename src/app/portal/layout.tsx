import { Suspense, type ReactNode } from "react";
import { ChildSwitcher } from "@/components/shells/child-switcher";
import { MobileShell } from "@/components/shells/mobile-shell";
import { UserMenu } from "@/components/shells/user-menu";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";

// Center branding comes from the request's host: render inside <Suspense> (see staff/layout.tsx).
export default function PortalLayout({ children }: LayoutProps<"/portal">) {
  return (
    <Suspense>
      <ThemedShell>{children}</ThemedShell>
    </Suspense>
  );
}

async function ThemedShell({ children }: { children: ReactNode }) {
  const theme = await getTenantTheme();
  return (
    <MobileShell
      shell="portal"
      theme={theme}
      headerEnd={
        <>
          {/* TODO: the signed-in parent's children. Hidden while there is fewer than two. */}
          <ChildSwitcher items={[]} />
          <UserMenu />
        </>
      }
    >
      {children}
    </MobileShell>
  );
}

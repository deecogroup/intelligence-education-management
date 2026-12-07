import { Suspense, type ReactNode } from "react";
import { ChildSwitcher } from "@/components/shells/child-switcher";
import { MobileShell } from "@/components/shells/mobile-shell";
import { SignedInUserMenu } from "@/components/shells/signed-in-user-menu";
import { requireStaff } from "@/lib/auth";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";

// Center branding and the session come from the request: render inside <Suspense> (see
// staff/layout.tsx).
// TEMPORARY: parents and students sign in with a one-time code later (week 2). Until that
// exists the portal is closed to the public: only signed-in staff can open the placeholder.
export default function PortalLayout({ children }: LayoutProps<"/portal">) {
  return (
    <Suspense>
      <ThemedShell>{children}</ThemedShell>
    </Suspense>
  );
}

async function ThemedShell({ children }: { children: ReactNode }) {
  const [theme, session] = await Promise.all([getTenantTheme(), requireStaff()]);
  return (
    <MobileShell
      shell="portal"
      theme={theme}
      headerEnd={
        <>
          {/* TODO: the signed-in parent's children. Hidden while there is fewer than two. */}
          <ChildSwitcher items={[]} />
          <SignedInUserMenu session={session} />
        </>
      }
    >
      {children}
    </MobileShell>
  );
}

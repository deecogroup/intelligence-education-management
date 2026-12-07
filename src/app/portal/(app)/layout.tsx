import { getTranslations } from "next-intl/server";
import { Suspense, type ReactNode } from "react";
import { ChildSwitcher } from "@/components/shells/child-switcher";
import { MobileShell } from "@/components/shells/mobile-shell";
import { UserMenu } from "@/components/shells/user-menu";
import { requirePortal } from "@/lib/auth/portal";
import { portalSignOut } from "@/lib/auth/portal/actions";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";

// Parent and student portal (issue #43). Center branding and the portal session come from the
// request: render inside <Suspense> (see staff/layout.tsx). requirePortal() sends anyone
// without a valid portal session to /portal/sign-in; staff sessions never count here.
// The session gives ids only: pages show no family data until the portal request context
// exists (architecture.md §5).
export default function PortalLayout({ children }: LayoutProps<"/portal">) {
  return (
    <Suspense>
      <ThemedShell>{children}</ThemedShell>
    </Suspense>
  );
}

async function ThemedShell({ children }: { children: ReactNode }) {
  const [theme, session, t] = await Promise.all([getTenantTheme(), requirePortal(), getTranslations("shell.portalAccount")]);
  return (
    <MobileShell
      shell="portal"
      theme={theme}
      headerEnd={
        <>
          {/* Children's names need the portal context; hidden while there is fewer than two. */}
          <ChildSwitcher items={[]} />
          <UserMenu roleLabel={t(session.kind)} onSignOut={portalSignOut} showProfile={false} />
        </>
      }
    >
      {children}
    </MobileShell>
  );
}

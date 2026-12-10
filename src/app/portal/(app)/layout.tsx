import { getTranslations } from "next-intl/server";
import { Suspense, type ReactNode } from "react";
import { MobileShell } from "@/components/shells/mobile-shell";
import { UserMenu } from "@/components/shells/user-menu";
import { anonymousContext, withTenant } from "@/db";
import { portalPaymentsNavVisible } from "@/features/portal-payments/service";
import { requirePortal } from "@/lib/auth/portal";
import { portalSignOut } from "@/lib/auth/portal/actions";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";

// Parent and student portal (issue #43). Center branding and the portal session come from the
// request: render inside <Suspense> (see staff/layout.tsx). requirePortal() sends anyone
// without a valid portal session to /portal/sign-in; staff sessions never count here.
// The child switcher (#44) is on the portal home, under its heading: it needs the page's
// `?child=` parameter, which a layout does not get.
export default function PortalLayout({ children }: LayoutProps<"/portal">) {
  return (
    <Suspense>
      <ThemedShell>{children}</ThemedShell>
    </Suspense>
  );
}

async function ThemedShell({ children }: { children: ReactNode }) {
  const [theme, session, t] = await Promise.all([getTenantTheme(), requirePortal(), getTranslations("shell.portalAccount")]);
  // "Học phí" shows only while the account may see payments for a child (#132, defaults row 31).
  const paymentsVisible = await withTenant(anonymousContext(session.tenantId), (tx) => portalPaymentsNavVisible(tx, session));
  return (
    <MobileShell
      shell="portal"
      theme={theme}
      hiddenNavSegments={paymentsVisible ? [] : ["payments"]}
      headerEnd={<UserMenu roleLabel={t(session.kind)} onSignOut={portalSignOut} showProfile={false} />}
    >
      {children}
    </MobileShell>
  );
}

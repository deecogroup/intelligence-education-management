import { Suspense, type ReactNode } from "react";
import { SignedInUserMenu } from "@/components/shells/signed-in-user-menu";
import { StaffShell } from "@/components/shells/staff-shell";
import { requireStaff } from "@/lib/auth";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";

// The shell shows the center's branding (from the request's host) and the signed-in user
// (from the session cookie), so it renders inside <Suspense> (cacheComponents). The whole shell
// waits for both, so there is no flash of the default colors and nothing renders for a visitor
// without a valid session (requireStaff() redirects to /login). Pages that load data call
// requireStaff() themselves too (0007): layouts do not re-render on client navigation.
export default function StaffLayout({ children }: LayoutProps<"/staff">) {
  return (
    <Suspense>
      <ThemedShell>{children}</ThemedShell>
    </Suspense>
  );
}

async function ThemedShell({ children }: { children: ReactNode }) {
  const [theme, session] = await Promise.all([getTenantTheme(), requireStaff()]);
  return (
    <StaffShell theme={theme} userMenu={<SignedInUserMenu session={session} />}>
      {children}
    </StaffShell>
  );
}

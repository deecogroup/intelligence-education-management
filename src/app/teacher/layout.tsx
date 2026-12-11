import { Suspense, type ReactNode } from "react";
import { MobileShell } from "@/components/shells/mobile-shell";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { SignedInUserMenu } from "@/components/shells/signed-in-user-menu";
import { leaveRequestsEnabled } from "@/features/leave/flag";
import { requireStaff } from "@/lib/auth";
import { ClientMessages } from "@/i18n/client-messages";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";

// Center branding and the session come from the request: render inside <Suspense> (see
// staff/layout.tsx). Teachers are staff. Not the access check: each page calls
// requireStaff() and the permission checks itself (#6, src/app/entry-points.test.ts).
export default function TeacherLayout({ children }: LayoutProps<"/teacher">) {
  return (
    <ClientMessages area="teacher">
      <Suspense>
        <ThemedShell>{children}</ThemedShell>
      </Suspense>
    </ClientMessages>
  );
}

async function ThemedShell({ children }: { children: ReactNode }) {
  const [theme, session] = await Promise.all([getTenantTheme(), requireStaff()]);
  return (
    <MobileShell shell="teacher" theme={theme} headerEnd={
        <>
          {leaveRequestsEnabled() && <NotificationBell session={session} />}
          <SignedInUserMenu session={session} />
        </>
      }>
      {children}
    </MobileShell>
  );
}

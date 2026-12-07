import { Suspense, type ReactNode } from "react";
import { MobileShell } from "@/components/shells/mobile-shell";
import { UserMenu } from "@/components/shells/user-menu";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";

// Center branding comes from the request's host: render inside <Suspense> (see staff/layout.tsx).
export default function TeacherLayout({ children }: LayoutProps<"/teacher">) {
  return (
    <Suspense>
      <ThemedShell>{children}</ThemedShell>
    </Suspense>
  );
}

async function ThemedShell({ children }: { children: ReactNode }) {
  const theme = await getTenantTheme();
  return (
    <MobileShell shell="teacher" theme={theme} headerEnd={<UserMenu />}>
      {children}
    </MobileShell>
  );
}

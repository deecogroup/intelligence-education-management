import { Suspense, type ReactNode } from "react";
import { StaffShell } from "@/components/shells/staff-shell";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";

// The shell shows the center's branding, read from the request's host, so it renders inside
// <Suspense> (cacheComponents). The whole shell waits for the theme to avoid a flash of the
// default colors.
export default function StaffLayout({ children }: LayoutProps<"/staff">) {
  return (
    <Suspense>
      <ThemedShell>{children}</ThemedShell>
    </Suspense>
  );
}

async function ThemedShell({ children }: { children: ReactNode }) {
  const theme = await getTenantTheme();
  return <StaffShell theme={theme}>{children}</StaffShell>;
}

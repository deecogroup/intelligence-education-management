import { StaffShell } from "@/components/shells/staff-shell";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";

export default async function StaffLayout({ children }: LayoutProps<"/staff">) {
  const theme = await getTenantTheme();
  return <StaffShell theme={theme}>{children}</StaffShell>;
}

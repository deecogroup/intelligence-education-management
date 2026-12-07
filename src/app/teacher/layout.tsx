import { MobileShell } from "@/components/shells/mobile-shell";
import { UserMenu } from "@/components/shells/user-menu";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";

export default async function TeacherLayout({ children }: LayoutProps<"/teacher">) {
  const theme = await getTenantTheme();
  return (
    <MobileShell shell="teacher" theme={theme} headerEnd={<UserMenu />}>
      {children}
    </MobileShell>
  );
}

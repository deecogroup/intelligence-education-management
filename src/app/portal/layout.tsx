import { ChildSwitcher } from "@/components/shells/child-switcher";
import { MobileShell } from "@/components/shells/mobile-shell";
import { UserMenu } from "@/components/shells/user-menu";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";

export default async function PortalLayout({ children }: LayoutProps<"/portal">) {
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

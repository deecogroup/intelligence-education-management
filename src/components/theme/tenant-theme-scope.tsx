import type { ComponentProps, CSSProperties } from "react";
import { themeCssText, themeCssVars, type ResolvedTheme } from "@/lib/theme/tenant-theme";
import { cn } from "@/lib/utils";

/**
 * Applies a tenant's theme to the whole page, including dialogs and menus that
 * render outside the shell (portals). Use once per page, in the shell.
 */
export function TenantThemeStyle({ theme }: { theme: ResolvedTheme }) {
  // Values are validated hex colors (see resolveTheme), so this cannot inject CSS.
  return <style data-tenant-theme={theme.branded ? "branded" : "default"}>{`:root{${themeCssText(theme.colors)}}`}</style>;
}

/** Applies a theme to one part of a page only, e.g. a preview on the design system page. */
export function TenantThemeScope({
  theme,
  className,
  style,
  ...props
}: ComponentProps<"div"> & { theme: ResolvedTheme }) {
  return (
    <div
      data-tenant-theme={theme.branded ? "branded" : "default"}
      style={{ ...(themeCssVars(theme.colors) as CSSProperties), ...style }}
      className={cn("bg-background text-foreground", className)}
      {...props}
    />
  );
}

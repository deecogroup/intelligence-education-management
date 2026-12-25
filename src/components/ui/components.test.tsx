import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
import { TenantThemeScope, TenantThemeStyle } from "@/components/theme/tenant-theme-scope";
import { resolveTheme } from "@/lib/theme/tenant-theme";
import { Button } from "./button";
import { EmptyState } from "./empty-state";
import { ErrorState } from "./error-state";

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
      {node}
    </NextIntlClientProvider>,
  );
}

describe("base components", () => {
  it("renders button variants and the 44 px touch size", () => {
    const html = render(
      <Button size="lg" variant="outline">
        {vi.ui.save}
      </Button>,
    );
    expect(html).toContain("h-touch");
    expect(html).toContain("border-input");
    expect(html).toContain("Lưu");
  });

  it("renders empty and error states with given text", () => {
    expect(render(<EmptyState title={vi.ui.empty.title} />)).toContain("Chưa có dữ liệu");
    const error = render(<ErrorState title={vi.ui.error.title} />);
    expect(error).toContain('role="alert"');
    expect(error).toContain("Có lỗi xảy ra");
  });

  it("applies a tenant theme to the page and to a scoped preview", () => {
    const theme = resolveTheme({ primaryColor: "#0f766e" });
    const style = render(<TenantThemeStyle theme={theme} />);
    expect(style).toContain(":root{");
    expect(style).toContain("--primary:#0f766e;");
    expect(style).toContain('data-tenant-theme="branded"');
    const scope = render(<TenantThemeScope theme={resolveTheme(null)}>x</TenantThemeScope>);
    expect(scope).toContain('data-tenant-theme="default"');
    expect(scope).toContain("--primary:#1d4ed8");
  });

  it("gives every button size a 44 px height on coarse pointers", () => {
    for (const size of ["default", "sm", "lg", "icon", "icon-touch"] as const) {
      const html = render(<Button size={size}>x</Button>);
      const cls = /class="([^"]*)"/.exec(html)?.[1] ?? "";
      const ok = size === "icon-touch" ? cls.includes("size-touch") : cls.includes("pointer-coarse:h-touch") || cls.includes("pointer-coarse:size-touch");
      expect(ok, size).toBe(true);
    }
  });
});

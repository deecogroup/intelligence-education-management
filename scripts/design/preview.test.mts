import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { previewBanner, previewLabel } from "./preview.mts";

describe("previewLabel", () => {
  it("is null for main, empty and unset", () => {
    expect(previewLabel(undefined)).toBeNull();
    expect(previewLabel("")).toBeNull();
    expect(previewLabel("main")).toBeNull();
    expect(previewLabel("refs/heads/main")).toBeNull();
  });
  it("strips refs/heads/ and keeps the slash", () => {
    expect(previewLabel("refs/heads/ux/382-report-dashboards")).toBe("ux/382-report-dashboards");
    expect(previewLabel("a/42-excel-import")).toBe("a/42-excel-import");
  });
  it("replaces characters that are not safe in HTML or look like addresses", () => {
    expect(previewLabel('x"><script>@')).toBe("x---script--");
  });
  it("caps the length", () => {
    expect(previewLabel("b".repeat(200))).toHaveLength(80);
  });
});

describe("previewBanner", () => {
  const tpl = "<div>Bản xem trước: nhánh {{BRANCH}}</div>";
  it("is empty on main", () => expect(previewBanner(tpl, "main")).toBe(""));
  it("names the branch", () => expect(previewBanner(tpl, "platform/392-x")).toBe("<div>Bản xem trước: nhánh platform/392-x</div>"));
});

describe("preview-banner.html", () => {
  const tpl = readFileSync(path.join(import.meta.dirname, "demo/preview-banner.html"), "utf8");
  it("has the branch placeholder and keeps a crafted branch name inert", () => {
    expect(tpl).toContain("{{BRANCH}}");
    const html = previewBanner(tpl, 'refs/heads/x"><img src=x onerror=alert(1)>${{ github.token }}');
    expect(html).not.toMatch(/<img|\$\{\{|"></);
    expect(html).toContain("Bản xem trước: nhánh");
  });
});

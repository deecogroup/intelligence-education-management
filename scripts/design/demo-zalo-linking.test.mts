import { describe, expect, it } from "vitest";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";
import { PAGES, ZALO_LINKING_DEMO_DIR, zaloLinkingDemoPages } from "./demo-zalo-linking.mts";

describe("design pages of Zalo linking (#137)", () => {
  it("lists every page as design-only", () => {
    const listed = DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${ZALO_LINKING_DEMO_DIR}/`)).map((p) => p.path.replace(`/${ZALO_LINKING_DEMO_DIR}/`, ""));
    expect(new Set(listed)).toEqual(new Set(PAGES.map((p) => p.id)));
  });
  it("has no form and no script, and links under the base path", () => {
    for (const html of Object.values(zaloLinkingDemoPages("/repo"))) {
      expect(html).not.toMatch(/<form|<script/);
      for (const m of html.matchAll(/(?:href)="([^"]*)"/g)) expect(m[1].startsWith("/repo/")).toBe(true);
    }
  });
});

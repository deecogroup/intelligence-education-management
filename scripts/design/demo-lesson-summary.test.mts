import { describe, expect, it } from "vitest";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";
import {
  LESSON_SUMMARY_DEMO_DIR,
  PAGES,
  lessonSummaryDemoPages,
} from "./demo-lesson-summary.mts";

describe("design pages of the AI lesson summary (#138)", () => {
  it("lists every page as design-only", () => {
    const listed = DESIGN_ONLY_PAGES.filter((p) =>
      p.path.startsWith(`/${LESSON_SUMMARY_DEMO_DIR}/`),
    ).map((p) => p.path.replace(`/${LESSON_SUMMARY_DEMO_DIR}/`, ""));
    expect(new Set(listed)).toEqual(new Set(PAGES.map((p) => p.id)));
  });
  it("has no form and no script, and links under the base path", () => {
    for (const html of Object.values(lessonSummaryDemoPages("/repo"))) {
      expect(html).not.toMatch(/<form|<script/);
      for (const m of html.matchAll(/(?:href)="([^"]*)"/g))
        expect(m[1].startsWith("/repo/")).toBe(true);
    }
  });
  it("shows the button on every page but the one for a center that switched it off", () => {
    const pages = lessonSummaryDemoPages("");
    for (const p of PAGES)
      expect(
        pages[`${LESSON_SUMMARY_DEMO_DIR}/${p.id}.html`].includes(
          'class="btn write"',
        ),
      ).toBe(p.id !== "off");
  });
});

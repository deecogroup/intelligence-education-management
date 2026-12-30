import { describe, expect, it } from "vitest";
import { HELP_NEW, LESSONS_LEFT_HELP_DIR, PAGES_653, lessonsLeftHelpPages } from "./demo-lessons-left-help.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

describe("lessons-left help text design pages (#653)", () => {
  const pages = lessonsLeftHelpPages("/repo");
  const ids = new Set(PAGES_653.map((p) => p.id));

  it("every internal link leads to a generated page", () => {
    for (const [file, html] of Object.entries(pages)) {
      for (const m of html.matchAll(/href="(\/repo[^"]*)"/g)) {
        if (m[1] === "/repo/" || m[1].endsWith(".css")) continue;
        expect(ids.has(m[1].replace(`/repo/${LESSONS_LEFT_HELP_DIR}/`, "")), `${file}: ${m[1]}`).toBe(true);
      }
    }
  });

  it("the route list names exactly the generated pages", () => {
    expect(new Set(DESIGN_ONLY_PAGES.filter((p) => p.path.startsWith(`/${LESSONS_LEFT_HELP_DIR}/`)).map((p) => p.path.replace(`/${LESSONS_LEFT_HELP_DIR}/`, "")))).toEqual(ids);
  });

  it("before keeps the old wrong text, after states the last-lesson day and no longer says at least 1 lesson", () => {
    expect(pages[`${LESSONS_LEFT_HELP_DIR}/before.html`]).toContain("và còn ít nhất 1 buổi");
    for (const id of ["after", "after-manager"]) {
      const html = pages[`${LESSONS_LEFT_HELP_DIR}/${id}.html`];
      expect(html).not.toContain("ít nhất 1 buổi");
      expect(html).toContain("còn 0 buổi");
    }
    expect(HELP_NEW).toContain("Để trống");
    expect(HELP_NEW).toContain("Thay đổi chỉ ảnh hưởng đến giá tính sau đó");
  });
});

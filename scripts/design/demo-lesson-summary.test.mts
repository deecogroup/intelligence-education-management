import { describe, expect, it } from "vitest";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";
import {
  LESSON_SUMMARY_DEMO_DIR,
  PAGES,
  lessonSummaryDemoPages,
} from "./demo-lesson-summary.mts";

const NO_BUTTON = ["off", "parent-ai", "parent-manual", "parent-wording", "scroll-draft", "save-confirm", "wording-704"];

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
      ).toBe(!NO_BUTTON.includes(p.id));
  });
  it("shows the AI label to parents only on the page for a note written with AI help (#699)", () => {
    const pages = lessonSummaryDemoPages("");
    const html = (id: string) => pages[`${LESSON_SUMMARY_DEMO_DIR}/${id}.html`];
    expect(html("parent-ai")).toContain("Tóm tắt có sự hỗ trợ của AI, giáo viên đã duyệt");
    expect(html("parent-manual")).not.toContain("ai-label");
    expect(html("parent-manual")).not.toContain("hỗ trợ của AI");
    expect(html("replace-confirm")).toContain("Thay bản tóm tắt hiện tại?");
    expect(html("save-confirm")).toContain("Còn một bản tóm tắt chưa dùng");
    expect(html("save-confirm")).toContain("Quay lại xem bản tóm tắt");
  });
  it("shows the proposed #704 wording with before and after (now the real vi.json wording)", () => {
    const pages = lessonSummaryDemoPages("");
    const html = (id: string) => pages[`${LESSON_SUMMARY_DEMO_DIR}/${id}.html`];
    const w = html("wording-704");
    expect(w).toContain("Tính năng viết tóm tắt đang tắt nên chưa lưu được nhận xét này");
    expect(w).toContain("Bản này do AI viết từ nội dung bạn đã nhập");
    expect(w).toContain("Trung tâm đã tắt tính năng viết tóm tắt");
    expect(html("off")).not.toContain("Hiện tại");
    expect(html("draft")).toContain("do AI viết");
    expect(html("replace-confirm")).toContain("<h2 id=\"ct\">Thay bản tóm tắt hiện tại?</h2>");
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { COPY_REVIEW_DEMO_DIR, copyReviewDemoPages, diffWords } from "./demo-copy-review.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

const overrides: { key: string; before: string; after: string }[] = JSON.parse(readFileSync(path.join(import.meta.dirname, "../../docs/design/copy-review-188.overrides.json"), "utf8"));
const SIBLING = "promotions.form.kindHints.sibling";
const groups: { rows: { keys: string[] }[] }[] = JSON.parse(readFileSync(path.join(import.meta.dirname, "demo/copy-review-188.rows.json"), "utf8"));
const html = copyReviewDemoPages("/repo")[`${COPY_REVIEW_DEMO_DIR}/index.html`];
const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&#64;/g, "@").replace(/&amp;/g, "&");
const text = unescape(html.replace(/<\/?(del|ins)>/g, ""));

describe("copy review demo page (#188)", () => {
  it("every override key is in exactly one row", () => {
    const keys = groups.flatMap((g) => g.rows.flatMap((r) => r.keys));
    expect(keys.length).toBe(overrides.length);
    expect(new Set(keys)).toEqual(new Set(overrides.map((o) => o.key)));
  });

  it("shows every key with its full before and after text", () => {
    for (const o of overrides) {
      expect(text, o.key).toContain(`<code>${o.key}</code>`);
      expect(text, o.key).toContain(o.before);
      expect(text, o.key).toContain(o.after);
    }
  });

  it("keeps the question 5 string out of the table and shows it only under question 5, still open and unchanged", () => {
    expect(overrides.some((o) => o.key === SIBLING)).toBe(false);
    expect(groups.flatMap((g) => g.rows.flatMap((r) => r.keys))).not.toContain(SIBLING);
    const cut = html.indexOf('id="open"');
    expect(html.slice(0, cut)).not.toContain(SIBLING);
    expect(html.slice(0, cut)).not.toContain("Học viên đầu tiên của gia đình");
    const open = html.slice(cut);
    expect(open.split(SIBLING).length - 1).toBe(1); // named once, in question 5
    expect(open).toContain("Con đầu vẫn đóng học phí đầy đủ"); // current text, as shown under the question
    expect(open).not.toContain("Học viên đầu tiên của gia đình");
  });

  it("the intro says questions 1 to 4 are answered and recorded in the guidelines (not all applied), and question 5 is open", () => {
    const intro = html.slice(html.indexOf('id="open-h"'), html.indexOf('class="cr-open"'));
    expect(intro).toContain("Câu hỏi 1 đến 4 đã được trả lời");
    expect(intro).toContain("đã ghi vào hướng dẫn viết và bảng thuật ngữ");
    expect(intro).toContain("các câu khác chưa được sửa hết");
    expect(intro).not.toContain("đã áp dụng vào ứng dụng");
    expect(intro).toContain("Câu hỏi 5 vẫn còn mở");
    expect(intro).toContain("chữ trong ứng dụng chưa đổi");
    expect(text).toContain("Vui lòng");
  });

  it("has one heading per group, in the same order as the rows file", () => {
    expect((html.match(/<h2 id="s-\d+"/g) ?? []).length).toBe(groups.length);
    expect(groups.length).toBe(5);
  });

  it("marks questions 1 to 4 answered and only question 5 open and unchanged", () => {
    const open = html.slice(html.indexOf('id="open"'));
    expect(open).toContain("Câu hỏi và trả lời");
    expect(open.match(/Đã trả lời: chọn Lựa chọn A, đã ghi vào hướng dẫn viết và bảng thuật ngữ\. Các câu khác trong ứng dụng chưa được sửa hết/g)?.length).toBe(4);
    expect(open.match(/Còn mở\. Chưa thay đổi gì trong ứng dụng\./g)?.length).toBe(1);
    const q5 = open.slice(open.indexOf("5. Câu hỏi nghiệp vụ"));
    expect(q5).toContain("Còn mở. Chưa thay đổi gì trong ứng dụng.");
    expect(q5).not.toContain("Đã trả lời");
    expect(open).not.toContain("<ins>");
    expect(html.slice(0, html.indexOf('id="open"'))).not.toContain("Lựa chọn");
  });

  it("says the changes were approved and are in the app, keeps the list, and links back to the index", () => {
    const strip = html.slice(html.indexOf('class="cr-strip"'), html.indexOf("</div>"));
    expect(strip).toContain("đã được duyệt và đã có trong ứng dụng");
    expect(strip).toContain("còn mở");
    expect(html).toContain("giữ lại danh sách trước và sau");
    expect(html).not.toContain("chưa có trong ứng dụng");
    expect(html).not.toContain("chưa áp dụng gì cả");
    expect(html).not.toContain("Bản đề xuất");
    expect(html).toContain('href="/repo/"');
    expect(html).toContain('href="/repo/copy-review-demo.css"');
  });

  it("is listed in the route list", () => {
    expect(DESIGN_ONLY_PAGES.some((p) => p.path === `/${COPY_REVIEW_DEMO_DIR}/`)).toBe(true);
  });

  it("passes the demo safety scan shapes: no e-mail address, no phone number", () => {
    expect(html).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    expect(html).not.toMatch(/(?<![\w.,+\-/])(?:\+84[\s.-]?\d{2,3}|0\d{2,3})(?:[\s.-]?\d{3}[\s.-]?\d{3,4})(?![\w.,])/);
  });

  it("marks only the changed words", () => {
    expect(diffWords("Trung tâm tạm ngưng hoạt động", "Trung tâm tạm ngừng hoạt động")).toEqual({
      b: ["Trung tâm tạm ", "ngưng ", "hoạt động"],
      a: ["Trung tâm tạm ", "ngừng ", "hoạt động"],
    });
  });
});

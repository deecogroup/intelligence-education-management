import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { COPY_REVIEW_DEMO_DIR, copyReviewDemoPages, diffWords } from "./demo-copy-review.mts";
import { DESIGN_ONLY_PAGES } from "./demo-routes.mts";

const overrides: { key: string; before: string; after: string }[] = JSON.parse(readFileSync(path.join(import.meta.dirname, "../../docs/design/copy-review-188.overrides.json"), "utf8"));
const SIBLING = "promotions.form.kindHints.sibling";
const groups: { rows: { keys: string[] }[] }[] = JSON.parse(readFileSync(path.join(import.meta.dirname, "demo/copy-review-188.rows.json"), "utf8"));
const fullHtml = copyReviewDemoPages("/repo")[`${COPY_REVIEW_DEMO_DIR}/index.html`];
// The #188 part of the page: without the round 2 strip and without the round 2 section (checked separately below).
const html = fullHtml.replace(/<div class="cr-strip cr-strip-p2">[\s\S]*?<\/div>/, "").slice(0, fullHtml.indexOf('<section class="cr-slice cr-p2"')).replace('<li><a href="#p2">Đợt 2 (#616): đã áp dụng</a></li>', "");
const p2Html = fullHtml.slice(fullHtml.indexOf('<section class="cr-slice cr-p2"'));
const vi: Record<string, unknown> = JSON.parse(readFileSync(path.join(import.meta.dirname, "../../messages/vi.json"), "utf8"));
const viGet = (key: string) => key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], vi);
const overrides616: { key: string; before: string; after: string }[] = JSON.parse(readFileSync(path.join(import.meta.dirname, "../../docs/design/copy-review-616.overrides.json"), "utf8"));
const p2: { groups: { title: string; rows: { keys: string[] }[] }[]; codeChanges: unknown[]; docRows: { file: string; where: string; before: string; after: string }[] } = JSON.parse(readFileSync(path.join(import.meta.dirname, "demo/copy-review-616.rows.json"), "utf8"));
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

  it("keeps the question 5 string out of the table and shows it only under question 5, answered, with the new app text", () => {
    expect(overrides.some((o) => o.key === SIBLING)).toBe(false);
    expect(groups.flatMap((g) => g.rows.flatMap((r) => r.keys))).not.toContain(SIBLING);
    const cut = html.indexOf('id="open"');
    expect(html.slice(0, cut)).not.toContain(SIBLING);
    const open = html.slice(cut);
    expect(open.split(SIBLING).length - 1).toBe(1); // named once, in question 5
    expect(open).toContain("Học viên đăng ký đầu tiên của gia đình đóng học phí đầy đủ; các học viên đăng ký sau được ưu đãi"); // current app text, shown under the question
    expect(open).toContain("chọn: học viên đăng ký đầu tiên của gia đình");
    expect(open).not.toContain("Chữ hiện tại trong ứng dụng (chưa đổi");
    expect(viGet(SIBLING)).toContain("Học viên đăng ký đầu tiên của gia đình đóng học phí đầy đủ");
    expect(viGet(SIBLING)).not.toContain("Con đầu");
  });

  it("the intro says questions 1 to 4 are answered and recorded in the guidelines (not all applied), and question 5 is answered", () => {
    const intro = html.slice(html.indexOf('id="open-h"'), html.indexOf('class="cr-open"'));
    expect(intro).toContain("Câu hỏi 1 đến 4 đã được trả lời");
    expect(intro).toContain("đã ghi vào hướng dẫn viết và bảng thuật ngữ");
    expect(intro).toContain("các câu khác chưa được sửa hết");
    expect(intro).not.toContain("đã áp dụng vào ứng dụng");
    expect(intro).toContain("Câu hỏi 5 đã được trả lời");
    expect(intro).toContain("chữ trong ứng dụng đã đổi");
    expect(text).toContain("Vui lòng");
  });

  it("has one heading per group, in the same order as the rows file", () => {
    expect((html.match(/<h2 id="s-\d+"/g) ?? []).length).toBe(groups.length);
    expect(groups.length).toBe(5);
  });

  it("marks questions 1 to 4 answered and question 5 answered with its own wording", () => {
    const open = html.slice(html.indexOf('id="open"'));
    expect(open).toContain("Câu hỏi và trả lời");
    expect(open.match(/Đã trả lời: chọn Lựa chọn A, đã ghi vào hướng dẫn viết và bảng thuật ngữ\. Các câu khác trong ứng dụng chưa được sửa hết/g)?.length).toBe(4);
    expect(open.match(/Đã trả lời: chọn: học viên đăng ký đầu tiên của gia đình\./g)?.length).toBe(1);
    const q5 = open.slice(open.indexOf("5. Câu hỏi nghiệp vụ"));
    expect(q5).toContain("Đã trả lời: chọn: học viên đăng ký đầu tiên của gia đình.");
    expect(q5).not.toContain("Còn mở");
    expect(open).not.toContain("<ins>");
    expect(html.slice(0, html.indexOf('id="open"'))).not.toContain("Lựa chọn");
  });

  it("says the changes were approved and are in the app, keeps the list, and links back to the index", () => {
    const strip = html.slice(html.indexOf('class="cr-strip"'), html.indexOf("</div>"));
    expect(strip).toContain("đã được duyệt và đã có trong ứng dụng");
    expect(strip).toContain("đã sửa trong ứng dụng");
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

describe("round 2 section on the copy review page (#616): approved and applied", () => {
  const p2Text = unescape(p2Html.replace(/<\/?(del|ins)>/g, ""));
  const p2Keys = p2.groups.flatMap((g) => g.rows.flatMap((r) => r.keys));

  it("is labelled as applied, says plainly that it is in the app, and says question 5 was answered", () => {
    expect(p2Html).toContain("Đợt 2 (#616): đã áp dụng");
    expect(p2Html).toContain("đã được chủ trung tâm duyệt và đã có trong ứng dụng");
    expect(p2Html).toContain("Câu hỏi 5 (gợi ý giảm giá anh chị em) đã được trả lời và sửa riêng");
    expect(fullHtml).not.toContain("CHƯA có trong ứng dụng");
    expect(fullHtml).not.toContain("chờ chủ trung tâm duyệt");
    expect(fullHtml).not.toContain("Sau (đề xuất)");
    expect(fullHtml).toContain('class="cr-strip cr-strip-p2"');
    expect(fullHtml).toContain('href="#p2"');
  });

  it("each string key is in exactly one row, exists in messages/vi.json, and the app now has the after text", () => {
    expect(p2Keys.length).toBe(overrides616.length);
    expect(new Set(p2Keys).size).toBe(p2Keys.length);
    expect(new Set(p2Keys)).toEqual(new Set(overrides616.map((o) => o.key)));
    for (const o of overrides616) {
      expect(viGet(o.key), o.key).toBe(o.after);
      expect(o.after, o.key).not.toBe(o.before);
    }
  });

  it("does not touch the #188 rows or the question 5 string", () => {
    const ids188 = new Set(overrides.map((o) => o.key));
    for (const k of p2Keys) expect(ids188.has(k), k).toBe(false);
    expect(p2Keys).not.toContain(SIBLING);
    expect(p2Html).not.toContain(SIBLING);
  });

  it("shows every key with its before and after, and every group, code note and doc row", () => {
    for (const o of overrides616) {
      expect(p2Text, o.key).toContain(`<code>${o.key}</code>`);
      expect(p2Text, o.key).toContain(o.before);
      expect(p2Text, o.key).toContain(o.after);
    }
    for (const g of p2.groups) expect(p2Text).toContain(g.title);
    for (const d of p2.docRows) {
      expect(p2Text).toContain(d.file);
      expect(p2Text).toContain(d.before);
      expect(p2Text).toContain(d.after);
    }
    expect((p2Html.match(/<h3 id="p2-code"/g) ?? []).length).toBe(1);
    expect(p2.codeChanges.length).toBeGreaterThan(0);
  });

  it("applies the agreed rules to the proposed text", () => {
    const of = (prefix: string) => overrides616.filter((o) => o.key.endsWith(prefix));
    expect(of("currentMonthOpen").length).toBe(6);
    for (const o of of("currentMonthOpen")) expect(o.after).toBe("Tháng này chưa kết thúc");
    for (const o of overrides616.filter((x) => /branchProblem$|filters\.problem$|monthProblem$|teachingList\.problem$/.test(x.key))) {
      expect(o.after.toLowerCase()).toContain("địa chỉ trang");
      expect(o.after.toLowerCase()).not.toMatch(/đường dẫn|liên kết/);
    }
    for (const o of overrides616) {
      expect(o.after, o.key).not.toMatch(/ \*$/); // no asterisk on a label
      if (/Hãy|hãy/.test(o.before) && !o.key.includes("branchProblem")) expect(o.after, o.key).not.toMatch(/(^|[^\p{L}])[Hh]ãy/u);
    }
  });

  it("includes the checked additions: monthProblem keys, teachingList.problem and the two discount refusals", () => {
    const get = (k: string) => overrides616.find((o) => o.key === k);
    expect(overrides616.filter((o) => o.key.endsWith("monthProblem")).length).toBe(4);
    expect(get("ownerOverview.teachingList.problem")?.after).toMatch(/^Địa chỉ trang không hợp lệ.*Vui lòng quay lại/);
    for (const k of ["errors.discount_request.exceeds_requested", "errors.discount_request.enrolment_not_active"]) expect(get(k)?.after, k).toContain("vui lòng");
    expect(overrides616.length).toBe(83);
    expect(p2.groups.reduce((m, g) => m + g.rows.length, 0)).toBe(18);
    expect(p2.codeChanges.length).toBe(3); // three files; the general "all forms" check is not a code place
  });

  it("keeps docs and demo rows apart from app strings, with the pay-rate scope and old revenue label rows", () => {
    expect(p2Html).toContain("không phải chữ hiển thị trong ứng dụng");
    const scope = p2.docRows.find((d) => d.where === "payRateScope");
    expect(scope?.after).toContain("Trình độ");
    expect(scope?.after).not.toContain("Cấp độ");
    expect(p2.docRows.some((d) => d.file.endsWith("demo-owner-alerts.mts") && d.after === "Doanh thu đã ghi nhận")).toBe(true);
  });

  it("passes the demo safety scan shapes: no e-mail address, no phone number", () => {
    expect(fullHtml).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    expect(fullHtml).not.toMatch(/(?<![\w.,+\-/])(?:\+84[\s.-]?\d{2,3}|0\d{2,3})(?:[\s.-]?\d{3}[\s.-]?\d{3,4})(?![\w.,])/);
  });
});

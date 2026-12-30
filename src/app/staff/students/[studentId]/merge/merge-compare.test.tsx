// The hint under the "Thông tin thêm" row of the merge compare (#651): shown only when the two records' extra fields differ,
// with the approved text, and never naming a field.
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import vi_messages from "../../../../../../messages/vi.json";

vi.mock("../../merge-actions", () => ({ mergeStudentsAction: vi.fn(), mergeGuardiansAction: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ children }: { children: unknown }) => children }));

import { MergeCompare, type CompareRow } from "./merge-compare";

const HINT = "Giá trị chỉ một hồ sơ có sẽ được giữ lại. Lựa chọn của bạn chỉ quyết định ở những mục cả hai hồ sơ đều có giá trị.";

function render(rows: CompareRow[]) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" timeZone="Asia/Ho_Chi_Minh" messages={vi_messages as never}>
      <MergeCompare kind="student" keptId="k" mergedId="m" keptVersion={1} mergedVersion={1} keptName="A (Mẫu)" mergedName="B (Mẫu)" rows={rows} counts={null} kids={null} conflicts={[]} canConfirm profileHref="/x" />
    </NextIntlClientProvider>,
  );
}

const school: CompareRow = { field: "school", label: "Trường", keptText: "Trường A", mergedText: "Trường B", same: false };
const customDiffer: CompareRow = { field: "custom_fields", label: "Thông tin thêm", keptText: "Ca học: Sáng", mergedText: "Ca học: Chiều; Anh chị em: 2", same: false };
const customSame: CompareRow = { field: "custom_fields", label: "Thông tin thêm", keptText: "Ca học: Sáng", mergedText: "Ca học: Sáng", same: true };

describe("MergeCompare custom-fields hint", () => {
  it("shows the approved note when the extra fields differ", () => {
    const html = render([school, customDiffer]);
    expect(html).toContain('data-testid="merge-custom-hint"');
    expect(html).toContain(HINT);
    expect(html.indexOf("merge-row-custom_fields")).toBeLessThan(html.indexOf("merge-custom-hint"));
  });
  it("has no note when the extra fields are identical, or other rows differ", () => {
    expect(render([school, customSame])).not.toContain("merge-custom-hint");
    expect(render([school])).not.toContain("merge-custom-hint");
  });
  it("the message is the approved text", () => {
    expect(vi_messages.recordMerge.compare.customHint).toBe(HINT);
  });
});

import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi as vitest } from "vitest";
import vi from "../../../../../messages/vi.json";
import type { NextLevelView } from "@/features/next-level/types";
import { NextLevelTab } from "./next-level-tab";

vitest.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const SUCCESSOR_ID = "00000000-0000-4000-8000-0000000c0002";
const view = (successor: NextLevelView["successor"]): NextLevelView => ({
  class: { id: "00000000-0000-4000-8000-0000000c0001", code: "LOP-MAU", name: "Lớp mẫu", branchId: "b", courseId: "c", courseName: "Khóa mẫu", status: "finished", lastSessionDate: "2027-03-31" },
  state: "none",
  leadDays: 28,
  availableFrom: null,
  nextCourse: null,
  timeZone: "Asia/Ho_Chi_Minh",
  today: "2027-04-10",
  proposal: null,
  successor,
  students: [],
  canConfirm: false,
});
const render = (v: NextLevelView) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi}>
      <NextLevelTab view={v} options={null} />
    </NextIntlClientProvider>,
  );

describe("NextLevelTab, a finished class (#406)", () => {
  it("links to the next-level class when there is one", () => {
    const html = render(view({ id: SUCCESSOR_ID, code: "LOP-MAU-2", name: "Lớp kế tiếp", status: "planned", startDate: "2027-04-14", unscheduled: false, waitingCount: 0 }));
    expect(html).toContain(`href="/staff/classes/${SUCCESSOR_ID}"`);
    expect(html).toContain("Lớp kế tiếp:");
    expect(html).toContain("LOP-MAU-2");
  });
  it("shows only the explanation without one", () => {
    const html = render(view(null));
    expect(html).not.toContain("next-level-successor-none");
    expect(html).toContain("Chưa có đề xuất lớp kế tiếp");
  });
});

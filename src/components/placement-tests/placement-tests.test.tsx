import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import vi_messages from "../../../messages/vi.json";
import { LeadPlacementTests } from "@/app/staff/students/[studentId]/lead-placement-tests";
import type { LeadPlacementTest, PlacementResultView } from "@/features/placement-tests/types";
import { PlacementResultDialog } from "./result-dialog";
import { ResultSummary } from "./result-summary";

// Rendering of the placement test screens (issue #165): Vietnamese text from the message files, the
// states, the buttons each viewer gets, and the result with its decimal comma. The Server Actions are
// stand-ins (they need a request).
vi.mock("@/app/staff/students/placement-actions", () => ({
  cancelPlacementTestAction: vi.fn(),
  removePlacementResultAction: vi.fn(),
  savePlacementResultAction: vi.fn(),
}));

const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi_messages} timeZone="Asia/Ho_Chi_Minh">
      {node}
    </NextIntlClientProvider>,
  ).replace(/ /g, " ");
const noRawKeys = (html: string) => expect(html).not.toMatch(/\b(placementTests|errors|ui)\.[a-z]\w*(\.\w+)*/);

const result: PlacementResultView = { assessmentId: "r1", version: 1, assessedOn: "2027-02-07", score: "6.50", maxScore: "9.00", scale: "Thang mẫu", level: "Starters", comment: "Nhận xét mẫu", mine: true };
const test = (over: Partial<LeadPlacementTest> = {}): LeadPlacementTest => ({
  placementTestId: "t1",
  roomBookingId: "b1",
  bookingVersion: 1,
  branchId: "br1",
  roomName: "Phòng 101",
  teacherName: "Giáo viên Mẫu",
  startsAt: "2027-02-07T02:00:00.000Z",
  endsAt: "2027-02-07T03:00:00.000Z",
  state: "booked",
  result: null,
  canCancel: true,
  canEditResult: true,
  ...over,
});
const props = { studentName: "Học viên Mẫu", today: "2027-02-01", timeZone: "Asia/Ho_Chi_Minh" };

describe("ResultSummary", () => {
  it("shows the day, the score with its maximum and the decimal comma, the scale, level and comment", () => {
    const html = wrap(<ResultSummary result={{ ...result, score: "6.50", maxScore: "10.00" }} />);
    noRawKeys(html);
    expect(html).toContain("07/02/2027");
    expect(html).toContain("Điểm: 6,5 / 10");
    expect(html).toContain("Thang điểm: Thang mẫu");
    expect(html).toContain("Trình độ: Starters");
    expect(html).toContain("Nhận xét: Nhận xét mẫu");
  });

  it("leaves out what was not entered", () => {
    const html = wrap(<ResultSummary result={{ ...result, score: null, maxScore: null, scale: null, comment: null }} />);
    expect(html).toContain("Trình độ: Starters");
    expect(html).not.toContain("Điểm:");
    expect(html).not.toContain("Thang điểm");
    expect(html).not.toContain("Nhận xét");
  });
});

describe("LeadPlacementTests", () => {
  it("says there is no test yet", () => {
    const html = wrap(<LeadPlacementTests tests={[]} {...props} />);
    noRawKeys(html);
    expect(html).toContain("Chưa đặt lịch kiểm tra đầu vào nào.");
  });

  it("shows a booked test in the center's time zone with the room, the teacher and both buttons", () => {
    const html = wrap(<LeadPlacementTests tests={[test()]} {...props} />);
    noRawKeys(html);
    expect(html).toContain("07/02/2027 · 09:00–10:00"); // 02:00Z is 09:00 in Ho Chi Minh City
    expect(html).toContain("Phòng 101");
    expect(html).toContain("Giáo viên Giáo viên Mẫu");
    expect(html).toContain("Đã đặt lịch");
    expect(html).toContain("Nhập kết quả");
    expect(html).toContain("Hủy lịch");
  });

  it("a done test shows the result and offers to change it, not to cancel", () => {
    const html = wrap(<LeadPlacementTests tests={[test({ state: "done", result, canCancel: false })]} {...props} />);
    expect(html).toContain("Đã có kết quả");
    expect(html).toContain("Trình độ: Starters");
    expect(html).toContain("Sửa kết quả");
    expect(html).not.toContain("Nhập kết quả");
    expect(html).not.toContain('data-testid="cancel-placement"');
  });

  it("a viewer who may do neither (accountant, sales on another's result) gets no buttons; a cancelled test shows its state only", () => {
    const readOnly = wrap(<LeadPlacementTests tests={[test({ canCancel: false, canEditResult: false })]} {...props} />);
    expect(readOnly).not.toContain("Nhập kết quả");
    expect(readOnly).not.toContain("Hủy lịch");
    const cancelled = wrap(<LeadPlacementTests tests={[test({ state: "cancelled", canCancel: false, canEditResult: false })]} {...props} />);
    expect(cancelled).toContain("Đã hủy");
    expect(cancelled).not.toContain("Nhập kết quả");
  });
});

describe("PlacementResultDialog", () => {
  const dialog = (existing: PlacementResultView | null) =>
    wrap(<PlacementResultDialog placementTestId="t1" studentName="Học viên Mẫu" existing={existing} today="2027-02-01" save={vi.fn()} remove={vi.fn()} />);

  it("offers 'Nhập kết quả' for a new result and 'Sửa kết quả' for a stored one (the form opens on click)", () => {
    expect(dialog(null)).toContain("Nhập kết quả");
    expect(dialog(result)).toContain("Sửa kết quả");
  });
});

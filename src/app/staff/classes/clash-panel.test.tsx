import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Clash } from "@/features/clashes/types";
import vi from "../../../../messages/vi.json";
import { ClashPanel } from "./clash-panel";

const outside = (n: number): Clash => ({
  key: `s${n}`,
  date: `2027-03-0${n}`,
  startsAt: `2027-03-0${n}T11:00:00.000Z`,
  endsAt: `2027-03-0${n}T12:30:00.000Z`,
  kind: "teacher_unavailable",
  severity: "warning",
  teacherId: "t1",
  reason: "outside_hours",
});

const studentClash: Clash = {
  key: "x1",
  date: "2027-03-02",
  startsAt: "2027-03-02T11:00:00.000Z",
  endsAt: "2027-03-02T12:30:00.000Z",
  kind: "student",
  severity: "override",
  studentId: "s1",
  studentCode: "HV0001",
  fullName: "Học viên Bé An (Mẫu)",
  with: { classSessionId: "c1", classId: "k1", className: "Lớp B (Mẫu)", classCode: "TN2-B", startsAt: "2027-03-02T11:00:00.000Z", endsAt: "2027-03-02T12:30:00.000Z" },
};

const render = (props: { report: Parameters<typeof ClashPanel>[0]["report"]; failed?: boolean; context?: "class" | "roster" }) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
      <ClashPanel checking={false} reason="" onReason={() => {}} reasonError={false} {...props} />
    </NextIntlClientProvider>,
  );

describe("clash panel", () => {
  it("groups identical repeated warnings into one line with the count and dates", () => {
    const out = render({ report: { clashes: [1, 2, 3].map(outside), canOverride: true, timeZone: "Asia/Ho_Chi_Minh" } });
    expect(out.match(/data-testid="clash-item"/g)).toHaveLength(1);
    expect(out).toContain('data-count="3"');
    expect(out).toContain("3 buổi: 01/03/2027, 02/03/2027, 03/03/2027");
  });

  it("says the check could not be done when the preview failed", () => {
    const out = render({ report: null, failed: true });
    expect(out).toContain("Chưa kiểm tra được trùng lịch.");
  });

  it("renders nothing without a report, a check or a failure", () => {
    expect(render({ report: null })).toBe("");
  });

  it("offers 'see more' only for lines beyond the cap, counted per group", () => {
    const distinct = (n: number): Clash => ({ ...outside(1), key: `d${n}`, kind: "closed_day", severity: "warning", scope: "branch", holidayName: `Ngày ${n}` } as unknown as Clash);
    const out = render({ report: { clashes: Array.from({ length: 8 }, (_, i) => distinct(i)), canOverride: true, timeZone: "Asia/Ho_Chi_Minh" } });
    expect(out).toContain("Xem thêm 2 mục");
  });

  it("adding a student (roster): sales is told to ask a manager, with no reason picker", () => {
    const out = render({ context: "roster", report: { clashes: [studentClash], canOverride: false, timeZone: "Asia/Ho_Chi_Minh" } });
    expect(out).toContain("Học viên bị trùng lịch học. Vui lòng nhờ quản lý chi nhánh hoặc chủ trung tâm xếp lớp này.");
    expect(out).toContain("Học viên Bé An (Mẫu) (HV0001) đang học lớp TN2-B – Lớp B (Mẫu) (18:00–19:30).");
    expect(out).not.toContain("Lý do vẫn xếp lớp");
    expect(out).not.toContain("lưu lớp");
  });

  it("adding a student (roster): a manager gets the reason picker worded for placing", () => {
    const out = render({ context: "roster", report: { clashes: [studentClash], canOverride: true, timeZone: "Asia/Ho_Chi_Minh" } });
    expect(out).toContain("Quản lý chi nhánh hoặc chủ trung tâm chọn lý do để vẫn xếp lớp.");
    expect(out).toContain("Lý do vẫn xếp lớp");
  });

  it("the class form keeps its own wording", () => {
    const out = render({ report: { clashes: [studentClash], canOverride: false, timeZone: "Asia/Ho_Chi_Minh" } });
    expect(out).toContain("lưu lớp này");
  });
});

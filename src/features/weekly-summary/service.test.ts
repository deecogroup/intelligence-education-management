import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
import { OWNER_ALERT_KINDS } from "@/db/schema";
import { OWNER_APPROVAL_TYPES } from "@/features/owner-approvals/types";
import { attendancePercent, renderOwnerWeeklySummary } from "./service";
import type { OwnerWeeklySummary } from "./types";

const NBSP = "\u00a0";
const FULL: OwnerWeeklySummary = {
  centerName: "Trung tâm Mẫu A",
  weekStart: "2026-12-14",
  weekEnd: "2026-12-20",
  figures: {
    collectedVnd: { value: 42_500_000, before: 38_200_000 },
    newEnrolments: { value: 12, before: 9 },
    leavers: { value: 3, before: 5 },
    attendancePercent: { value: 92, before: 90 },
  },
  now: { overdueVnd: 3_000_000, overdueCount: 2, renewalsOpen: 7 },
  openAlerts: [
    { kind: "overdue_high", count: 1 },
    { kind: "class_under_minimum", count: 2 },
  ],
  approvals: {
    total: 4,
    byType: { discount: 2, refund: 1, commission_statement: 0, pay_statement: 1, promotion_draft: 0 },
  },
  overviewUrl: "https://mau-a.example.com/staff/overview",
};

describe("attendancePercent", () => {
  it("rounds half up and is null when nothing was marked", () => {
    expect(attendancePercent(0, 0)).toBeNull();
    expect(attendancePercent(46, 50)).toBe(92);
    expect(attendancePercent(1, 8)).toBe(13); // 12.5 -> 13
    expect(attendancePercent(1, 3)).toBe(33);
    expect(attendancePercent(2, 3)).toBe(67);
    expect(attendancePercent(0, 5)).toBe(0);
    expect(attendancePercent(5, 5)).toBe(100);
  });
});

describe("renderOwnerWeeklySummary (#162, ADR 0023 §5)", () => {
  it("renders every section, in Vietnamese, with the link to the overview", () => {
    const { subject, text } = renderOwnerWeeklySummary(FULL, "vi");
    expect(subject).toBe("Báo cáo tuần 14/12 – 20/12/2026 của Trung tâm Mẫu A");
    expect(text).toContain("Tuần vừa qua");
    expect(text).toContain(`- Tiền đã thu: 42.500.000${NBSP}₫ (tuần trước: 38.200.000${NBSP}₫)`);
    expect(text).toContain("- Ghi danh mới: 12 (tuần trước: 9)");
    expect(text).toContain("- Ngừng học: 3 (tuần trước: 5)");
    expect(text).toContain("- Tỷ lệ chuyên cần: 92% (tuần trước: 90%)");
    expect(text).toContain(`- Học phí quá hạn: 3.000.000${NBSP}₫ (2 ghi danh)`);
    expect(text).toContain("- Học viên cần gia hạn: 7");
    expect(text).toContain("Cảnh báo đang mở");
    expect(text).toContain("- Học phí quá hạn cao: 1");
    expect(text).toContain("- Lớp chưa đủ sĩ số tối thiểu: 2");
    expect(text).toContain("4 việc cần bạn duyệt:");
    expect(text).toContain("- Giảm giá: 2");
    expect(text).toContain("- Hoàn học phí: 1");
    expect(text).toContain("- Phiếu lương: 1");
    expect(text).not.toContain("- Bảng hoa hồng"); // types with none are left out
    expect(text).toContain("Xem tổng quan (cần đăng nhập): https://mau-a.example.com/staff/overview");
    expect(text.trimEnd().endsWith("Trung tâm Mẫu A")).toBe(true);
  });

  it("leaves the alerts and approvals sections out when their payload is null", () => {
    const { text } = renderOwnerWeeklySummary({ ...FULL, openAlerts: null, approvals: null }, "vi");
    expect(text).not.toContain("Cảnh báo đang mở");
    expect(text).not.toContain("đang chờ bạn");
    expect(text).toContain("Tính đến lúc gửi");
    expect(text).toContain("Xem tổng quan");
  });

  it("says so when there is nothing open, rather than leaving an empty heading", () => {
    const { text } = renderOwnerWeeklySummary(
      { ...FULL, openAlerts: [], approvals: { total: 0, byType: { discount: 0, refund: 0, commission_statement: 0, pay_statement: 0, promotion_draft: 0 } } },
      "vi",
    );
    expect(text).toContain("Không có cảnh báo nào đang mở.");
    expect(text).toContain("Không có việc nào đang chờ duyệt.");
  });

  it("shows zero marks and zero amounts as figures, not as a blank", () => {
    const { text } = renderOwnerWeeklySummary(
      {
        ...FULL,
        figures: {
          collectedVnd: { value: 0, before: 0 },
          newEnrolments: { value: 0, before: 0 },
          leavers: { value: 0, before: 0 },
          attendancePercent: { value: null, before: null },
        },
        now: { overdueVnd: 0, overdueCount: 0, renewalsOpen: 0 },
      },
      "vi",
    );
    expect(text).toContain(`- Tiền đã thu: 0${NBSP}₫ (tuần trước: 0${NBSP}₫)`);
    expect(text).toContain("- Ghi danh mới: 0 (tuần trước: 0)");
    expect(text).toContain("- Tỷ lệ chuyên cần: chưa có điểm danh (tuần trước: chưa có điểm danh)");
    expect(text).toContain(`- Học phí quá hạn: 0${NBSP}₫ (0 ghi danh)`);
    expect(text).not.toMatch(/undefined|NaN|\{|\}/);
  });

  it("has a Vietnamese label for every alert kind and every approval type", () => {
    const t = vi.messageTemplates.staffEmail.weeklySummary;
    for (const k of OWNER_ALERT_KINDS) expect((t.alertKind as Record<string, string>)[k], k).toMatch(/\S/);
    for (const k of OWNER_APPROVAL_TYPES) expect((t.approvalType as Record<string, string>)[k], k).toMatch(/\S/);
  });

  it("contains no student, guardian or staff name: only the center's name, figures and the link", () => {
    // The payload type has no field for a name; this checks the text against names that a seed holds.
    const fakeNames = ["Nguyễn Văn An", "Trần Thị Bình", "Lê Hoàng Chi", "Phạm Minh Dũng"];
    const { subject, text } = renderOwnerWeeklySummary(FULL, "vi");
    for (const name of fakeNames) {
      expect(subject).not.toContain(name);
      expect(text).not.toContain(name);
    }
    // Every line is a heading, a figure line, the link, the greeting or the closing.
    const known = /^(Xin chào,|Dưới đây là .+|Tuần vừa qua|Tính đến lúc gửi|Cảnh báo đang mở|Việc đang chờ bạn duyệt|- [^:]+: .+|\d+ việc cần bạn duyệt:|Xem tổng quan .+|Trân trọng,|Trung tâm Mẫu A|)$/u;
    for (const line of text.split("\n")) expect(line, line).toMatch(known);
    // No address or phone number either.
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
    expect(text).not.toMatch(/(?<![\d.])0\d{2,3}[ .]?\d{3}[ .]?\d{3,4}\b/);
  });
});

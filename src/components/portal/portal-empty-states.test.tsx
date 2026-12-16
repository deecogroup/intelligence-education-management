import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
import type { PortalAttendance } from "@/features/portal-attendance/service";
import type { PortalLessons, PortalProgress } from "@/features/portal-lessons/service";
import type { PortalPaymentsPage } from "@/features/portal-payments/service";
import type { PortalResults } from "@/features/portal-results/service";
import type { PortalTimetable } from "@/features/portal-timetable/service";
import { PortalAttendanceView } from "./portal-attendance";
import { PortalHomeView } from "./portal-home";
import { PortalLessonsView, PortalProgressView } from "./portal-lessons";
import { PortalPaymentsView } from "./portal-payments";
import { PortalResultsView } from "./portal-results";
import { PortalTimetableView } from "./portal-timetable";

// Empty states (#176 AC2): a family whose child has no lessons, classes, credits, results or tuition
// yet, and an account with no linked student. The seed always has data, so these render the views
// directly. Each must say why in Vietnamese; no raw message keys may show.
const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
      {node}
    </NextIntlClientProvider>,
  ).replace(/ /g, " ");

const child = { studentId: "00000000-0000-4000-8000-000000000001", fullName: "Học viên Mẫu" };
const one = { children: [child], showSwitcher: false, child };
const none = { children: [], showSwitcher: false, child: null };
// A message key that did not resolve renders as its path ("portalHome.summary.next.title").
const noRawKeys = (html: string) => expect(html).not.toMatch(/\b(portal[A-Z]\w*|shell|ui)\.[a-z]\w*(\.\w+)+/);

describe("portal home", () => {
  const empty = { nextSession: null, latestLesson: null, homework: [], credits: { available: 0, soonestValidUntil: null } };

  it("explains each empty card for a parent, with the balance card where payments are allowed", () => {
    const html = wrap(<PortalHomeView data={{ status: "ok", kind: "guardian", ...one, ...empty, balance: null, balanceVisible: true }} />);
    noRawKeys(html);
    expect(html).toContain("Chưa có buổi học sắp tới");
    expect(html).toContain("Chưa có báo cáo buổi học");
    expect(html).toContain("Không có bài tập nào đến hạn trong tuần này");
    expect(html).toContain("Chưa có lượt học bù nào");
    expect(html).toContain("Chưa có khoản học phí nào");
    expect(html).toContain("Phụ huynh có thể liên hệ trung tâm");
    expect(html).toContain("Học viên: Học viên Mẫu");
    expect(html.match(/data-testid="home-card-empty"/g)).toHaveLength(5);
  });

  it("addresses a student as 'bạn' and shows no balance card while payments are hidden", () => {
    const html = wrap(<PortalHomeView data={{ status: "ok", kind: "student", ...one, ...empty, balance: null, balanceVisible: false }} />);
    noRawKeys(html);
    expect(html).toContain("trung tâm xếp lịch cho bạn");
    expect(html).not.toContain('data-testid="home-card-balance"');
    expect(html).not.toContain("Học phí");
    expect(html.match(/data-testid="home-card-empty"/g)).toHaveLength(4);
    expect(html).not.toContain("Học viên: ");
  });

  it("shows paid-ahead money as its own line next to what is owed (defaults row 255)", () => {
    const bal = { owedVnd: 2_600_000, creditVnd: 200_000, overdueVnd: 0, nextDue: null, noPrice: false };
    const both = wrap(<PortalHomeView data={{ status: "ok", kind: "guardian", ...one, ...empty, balance: bal, balanceVisible: true }} />);
    expect(both).toContain("Còn phải đóng");
    expect(both).toContain('data-testid="home-balance-credit"');
    expect(both).toContain("Đóng dư");
    const creditOnly = wrap(<PortalHomeView data={{ status: "ok", kind: "guardian", ...one, ...empty, balance: { ...bal, owedVnd: 0 }, balanceVisible: true }} />);
    expect(creditOnly).toContain("Đóng dư");
    expect(creditOnly.match(/Đóng dư/g)).toHaveLength(1);
    const owedOnly = wrap(<PortalHomeView data={{ status: "ok", kind: "guardian", ...one, ...empty, balance: { ...bal, creditVnd: 0 }, balanceVisible: true }} />);
    expect(owedOnly).not.toContain("Đóng dư");
  });

  it("says when the account sees no student", () => {
    const html = wrap(<PortalHomeView data={{ status: "ok", kind: "guardian", ...none, ...empty, balance: null, balanceVisible: false }} />);
    expect(html).toContain("Chưa xem được thông tin học viên");
    expect(html).not.toContain("home-card-");
  });

  it("shows figures, due homework and links that keep the chosen child", () => {
    const html = wrap(
      <PortalHomeView
        data={{
          status: "ok",
          kind: "guardian",
          children: [child, { studentId: "00000000-0000-4000-8000-000000000002", fullName: "Học viên Hai" }],
          showSwitcher: false,
          child,
          nextSession: { id: "s", className: "Lớp mẫu", date: "07/12/2026", weekday: 1, startTime: "18:00", endTime: "19:30", cancelled: false, moved: false, makeup: true, branchName: "Chi nhánh mẫu", roomName: null, teacherName: null, originalDate: null, originalStartTime: null, added: null, roomChanged: false, substitute: false },
          latestLesson: { sessionId: "00000000-0000-4000-8000-0000000000aa", className: "Lớp mẫu", date: "2026-12-03", time: "18:00–19:30", topic: "Chủ đề mẫu", partial: false, exerciseCount: 1, attendance: "present" },
          homework: [{ sessionId: "x", className: "Lớp mẫu", title: "Bài tập mẫu", dueDate: "2026-12-11", inDays: 1 }],
          credits: { available: 2, soonestValidUntil: "2026-12-31" },
          balance: { owedVnd: 6_500_000, creditVnd: 0, overdueVnd: 1_000_000, nextDue: { date: "2026-12-15", amountVnd: 500_000 }, noPrice: false },
          balanceVisible: true,
        }}
      />,
    );
    noRawKeys(html);
    expect(html).toContain("Thứ Hai, 07/12/2026");
    expect(html).toContain("18:00–19:30");
    expect(html).toContain("Chủ đề mẫu");
    expect(html).toContain("hạn nộp ngày mai");
    expect(html).toContain("2 lượt học bù chưa dùng");
    expect(html).toContain("Dùng trước ngày 31/12/2026");
    expect(html).toContain("Còn phải đóng 6.500.000 ₫");
    expect(html).toContain("Quá hạn 1.000.000 ₫");
    expect(html).toContain("/portal/learning/00000000-0000-4000-8000-0000000000aa?child=00000000-0000-4000-8000-000000000001");
    expect(html).not.toContain('data-testid="home-card-empty"');
  });
});

describe("other portal pages with no data", () => {
  it("timetable: no classes, and no linked student", () => {
    const base = { status: "ok", kind: "guardian", sessions: [], classes: [] };
    const html = wrap(<PortalTimetableView upcoming={10} data={{ ...base, ...one } as Extract<PortalTimetable, { status: "ok" }>} />);
    noRawKeys(html);
    expect(html).toContain("Chưa có lớp đang học");
    const noChild = wrap(<PortalTimetableView upcoming={10} data={{ ...base, ...none } as Extract<PortalTimetable, { status: "ok" }>} />);
    expect(noChild).toContain("Chưa xem được thông tin học viên");
    expect(noChild).toContain("Lịch học");
  });

  it("lessons and syllabus", () => {
    const html = wrap(<PortalLessonsView data={{ status: "ok", kind: "guardian", ...one, items: [], next: null } as Extract<PortalLessons, { status: "ok" }>} />);
    noRawKeys(html);
    expect(html).toContain("Chưa có bài học nào");
    const progress = wrap(<PortalProgressView data={{ status: "ok", kind: "guardian", ...one, classes: [] } as unknown as Extract<PortalProgress, { status: "ok" }>} />);
    noRawKeys(progress);
    expect(progress).not.toMatch(/portalLessons\./);
  });

  it("attendance and make-up credits", () => {
    const html = wrap(<PortalAttendanceView data={{ status: "ok", kind: "student", ...one, items: [], next: null, credits: [] } as Extract<PortalAttendance, { status: "ok" }>} />);
    noRawKeys(html);
    expect(html).toContain("Chưa có");
  });

  it("results", () => {
    const html = wrap(<PortalResultsView data={{ status: "ok", kind: "guardian", ...one, items: [] } as Extract<PortalResults, { status: "ok" }>} />);
    noRawKeys(html);
    expect(html).toContain("Chưa có kết quả");
  });

  it("a result whose class name is unknown still renders, without a class line", () => {
    const item = { id: "r1", kind: "mid_course", date: "2026-10-15", className: null, score: "7,5", maxScore: "10", scale: null, level: null, comment: null };
    const html = wrap(<PortalResultsView data={{ status: "ok", kind: "guardian", ...one, items: [item] } as unknown as Extract<PortalResults, { status: "ok" }>} />);
    noRawKeys(html);
    expect(html).toContain('data-testid="portal-result"');
    expect(html).not.toContain("null");
  });

  it("payments", () => {
    const html = wrap(<PortalPaymentsView data={{ status: "ok", kind: "guardian", ...one, data: { enrolments: [], entries: [] } } as Extract<PortalPaymentsPage, { status: "ok" }>} />);
    noRawKeys(html);
    expect(html).toContain("Chưa có");
  });
});

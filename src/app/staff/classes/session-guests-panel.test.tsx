import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SessionGuest } from "@/features/classes/session-guests-types";
import vi from "../../../../messages/vi.json";
import { SessionGuestsResult, SessionGuestsWarning, releasedCount } from "./session-guests-panel";

const guest = (over: Partial<SessionGuest>): SessionGuest => ({
  kind: "makeup",
  outcome: "released",
  studentId: "s1",
  studentName: "Học viên E (Mẫu)",
  enrolmentId: "e1",
  creditId: "c1",
  placeId: "p1",
  classSessionId: "x1",
  classId: "k1",
  sequenceNo: 6,
  startsAt: "2027-03-08T11:00:00.000Z",
  day: "2027-03-08",
  ...over,
});
const makeup = guest({});
const trial = guest({ kind: "trial", studentId: "s2", studentName: "Học viên H (Mẫu)", enrolmentId: null, creditId: null, placeId: "p2" });
const keptTrial = guest({ kind: "trial", outcome: "kept", studentId: "s3", studentName: "Học viên K (Mẫu)", placeId: "p3" });

const render = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
      {node}
    </NextIntlClientProvider>,
  );

describe("session guests panel (#399)", () => {
  it("names each guest with the Học bù / Học thử tag and says the bookings are undone, with no message", () => {
    const out = render(<SessionGuestsWarning guests={[makeup, trial]} action="move" />);
    expect(out).toContain("Buổi này có 2 học viên đặt chỗ một ngày");
    expect(out).toContain("Học viên E (Mẫu)");
    expect(out).toContain("Học viên H (Mẫu)");
    expect(out).toContain("Học bù");
    expect(out).toContain("Học thử");
    expect(out).toContain("Khi dời buổi học, các lịch đặt này bị hủy");
    expect(out).toContain("Hệ thống không tự gửi tin nhắn cho các học viên này");
  });

  it("words the cancel and the timetable rebuild differently, and a kept trial as kept", () => {
    expect(render(<SessionGuestsWarning guests={[makeup]} action="cancel" />)).toContain("Khi hủy buổi học");
    expect(render(<SessionGuestsWarning guests={[makeup]} action="regenerate" />)).toContain("Thay đổi này ảnh hưởng 1 học viên đặt chỗ một ngày");
    const out = render(<SessionGuestsWarning guests={[keptTrial]} action="cancel" />);
    expect(out).toContain("vẫn giữ chỗ học thử");
    expect(out).not.toContain("các lịch đặt này bị hủy");
    expect(releasedCount([makeup, trial, keptTrial])).toBe(2);
  });

  it("renders nothing without guests", () => {
    expect(render(<SessionGuestsWarning guests={[]} action="move" />)).toBe("");
    expect(render(<SessionGuestsResult guests={[]} />)).toBe("");
  });

  it("the result lists who to contact with the next step for each released guest", () => {
    const out = render(<SessionGuestsResult guests={[makeup, trial, keptTrial]} />);
    expect(out).toContain("Cần liên hệ");
    expect(out).toContain("Đã hủy lịch đặt của 2 học viên.");
    expect(out).toContain("Lượt học bù đã trở về “Chưa dùng”");
    expect(out).toContain("Đã trả lại chỗ học thử");
    expect(out).toContain('aria-label="Xếp lịch học bù cho Học viên E (Mẫu)"');
    expect(out).toContain('aria-label="Đặt lịch học thử cho Học viên H (Mẫu)"');
    expect(out).toContain('href="/staff/students/s1"');
    expect(out).toContain('href="/staff/leads"');
    // The kept trial has no follow-up button.
    expect(out).not.toContain("cho Học viên K (Mẫu)");
  });
});

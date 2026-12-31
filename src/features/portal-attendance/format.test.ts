import { describe, expect, it } from "vitest";
import { attendanceMark, creditStatus, cursorParam, parseCursor, sessionMark, toAttendanceItem, toCredit, type AttendanceRow, type CreditRow } from "./format";

const TZ = "Asia/Ho_Chi_Minh";
const SID = "11111111-1111-4111-8111-111111111111";
const CHILD = "22222222-2222-4222-8222-222222222222";

const row = (over: Partial<AttendanceRow> = {}): AttendanceRow => ({
  class_session_id: SID,
  class_name: "Lớp TN1-A (Mẫu)",
  // 11:00 UTC = 18:00 in Asia/Ho_Chi_Minh.
  starts_at: "2026-12-07T11:00:00Z",
  ends_at: new Date("2026-12-07T12:30:00Z"),
  session_day: "2026-12-07",
  session_status: "taught",
  attendance_status: "present",
  is_makeup: false,
  has_report: false,
  teacher_note: null,
  ai_assisted: false,
  ...over,
});

describe("toAttendanceItem (#133 AC1)", () => {
  it("shows the local date and time range, the status and no link without a report", () => {
    expect(toAttendanceItem(row(), CHILD, TZ)).toEqual({
      sessionId: SID,
      className: "Lớp TN1-A (Mẫu)",
      date: "2026-12-07",
      time: "18:00–19:30",
      sessionStatus: "taught",
      attendance: "present",
      makeup: false,
      lessonHref: null,
      teacherNote: null,
      aiAssisted: false,
    });
  });

  it("links the lesson with the child when a report exists, and keeps the class note", () => {
    const v = toAttendanceItem(row({ has_report: true, teacher_note: "Cả lớp học tốt" }), CHILD, TZ);
    expect(v.lessonHref).toBe(`/portal/learning/${SID}?child=${CHILD}`);
    expect(v.teacherNote).toBe("Cả lớp học tốt");
  });

  it("carries the AI mark only with a note (#699)", () => {
    const marked = { has_report: true, ai_assisted: true };
    expect(toAttendanceItem(row({ ...marked, teacher_note: "Cả lớp học tốt" }), CHILD, TZ).aiAssisted).toBe(true);
    expect(toAttendanceItem(row({ ...marked, teacher_note: "  " }), CHILD, TZ).aiAssisted).toBe(false);
    expect(toAttendanceItem(row({ ...marked, teacher_note: null }), CHILD, TZ).aiAssisted).toBe(false);
    expect(toAttendanceItem(row({ has_report: true, teacher_note: "Cả lớp học tốt" }), CHILD, TZ).aiAssisted).toBe(false);
  });

  it("a make-up session in a class the child is not on (has_report false from the database): no link, no note", () => {
    expect(toAttendanceItem(row({ is_makeup: true, has_report: false, teacher_note: null }), CHILD, TZ)).toMatchObject({
      makeup: true,
      lessonHref: null,
      teacherNote: null,
    });
  });

  it("maps a missing mark to null, drops a blank note, marks cancelled, moved and make-up", () => {
    expect(toAttendanceItem(row({ attendance_status: null, teacher_note: "  " }), CHILD, TZ)).toMatchObject({ attendance: null, teacherNote: null });
    expect(toAttendanceItem(row({ session_status: "cancelled" }), CHILD, TZ).sessionStatus).toBe("cancelled");
    expect(toAttendanceItem(row({ session_status: "moved" }), CHILD, TZ).sessionStatus).toBe("moved");
    expect(toAttendanceItem(row({ is_makeup: true }), CHILD, TZ).makeup).toBe(true);
  });

  it("accepts a Date for the day and uses the local day across midnight UTC", () => {
    const v = toAttendanceItem(row({ session_day: new Date("2026-12-07T00:00:00Z"), starts_at: "2026-12-06T17:30:00Z", ends_at: "2026-12-06T19:00:00Z" }), CHILD, TZ);
    expect(v).toMatchObject({ date: "2026-12-07", time: "00:30–02:00" });
  });
});

describe("enum mapping", () => {
  it("maps unknown values safely", () => {
    expect(attendanceMark("present")).toBe("present");
    expect(attendanceMark("bogus")).toBeNull();
    expect(attendanceMark(null)).toBeNull();
    expect(sessionMark("bogus")).toBe("scheduled");
    expect(sessionMark("moved")).toBe("moved");
    expect(creditStatus("available")).toBe("available");
    expect(creditStatus("cancelled")).toBe("expired");
  });
});

const credit = (over: Partial<CreditRow> = {}): CreditRow => ({
  credit_id: "c1",
  status: "available",
  course_name: "Khóa Mẫu",
  missed_class_name: "Lớp TN1-A (Mẫu)",
  missed_on: "2026-12-01",
  valid_until: "2027-01-31",
  scheduled_class_name: null,
  scheduled_starts_at: null,
  scheduled_ends_at: null,
  scheduled_on: null,
  scheduled_branch_name: null,
  scheduled_room_name: null,
  ...over,
});

describe("toCredit (#133 AC2)", () => {
  it("an available credit has a valid-until day and no booking", () => {
    expect(toCredit(credit(), TZ)).toEqual({
      id: "c1",
      status: "available",
      courseName: "Khóa Mẫu",
      missedOn: "2026-12-01",
      missedClassName: "Lớp TN1-A (Mẫu)",
      validUntil: "2027-01-31",
      scheduled: null,
    });
  });

  it("a credit that never expires has a null valid-until", () => {
    expect(toCredit(credit({ valid_until: null }), TZ).validUntil).toBeNull();
  });

  it("a scheduled credit carries the make-up's date, local time, class, branch and room", () => {
    const v = toCredit(
      credit({
        status: "scheduled",
        scheduled_class_name: "Lớp Bù (Mẫu)",
        scheduled_starts_at: "2026-12-14T11:00:00Z",
        scheduled_ends_at: "2026-12-14T12:30:00Z",
        scheduled_on: new Date("2026-12-14T00:00:00Z"),
        scheduled_branch_name: "Chi nhánh 1 (Mẫu)",
        scheduled_room_name: null,
      }),
      TZ,
    );
    expect(v.scheduled).toEqual({ date: "2026-12-14", time: "18:00–19:30", className: "Lớp Bù (Mẫu)", branchName: "Chi nhánh 1 (Mẫu)", roomName: null });
  });
});

describe("cursor (shared with portal lessons)", () => {
  it("round-trips and an invalid cursor is the first page", () => {
    const c = { startsAt: "2026-12-07T11:00:00.000Z", sessionId: SID };
    expect(parseCursor(cursorParam(c))).toEqual(c);
    expect(parseCursor("garbage")).toBeNull();
    expect(parseCursor(undefined)).toBeNull();
    expect(parseCursor(`+275760-09-13T00:00:00Z_${SID}`)).toBeNull();
  });
});

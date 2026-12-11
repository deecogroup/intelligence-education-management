import { describe, expect, it } from "vitest";
import { hasChangeMark, toSessionView, withChange, type PortalSessionChange, type PortalSessionRow } from "./format";

const row = (over: Partial<PortalSessionRow> = {}): PortalSessionRow => ({
  classSessionId: "s1",
  className: "Lớp TN1-A (Mẫu)",
  // 11:00 UTC = 18:00 in Asia/Ho_Chi_Minh (UTC+7), Monday 07/12/2026.
  startsAt: new Date("2026-12-07T11:00:00Z"),
  endsAt: new Date("2026-12-07T12:30:00Z"),
  status: "scheduled",
  branchName: "Chi nhánh 1 (Mẫu)",
  roomName: "Phòng 101",
  teacherDisplayName: "Cô Mẫu",
  ...over,
});

describe("toSessionView (#44 AC2)", () => {
  it("shows the center's local date (dd/MM/yyyy), weekday and 24-hour times", () => {
    expect(toSessionView(row(), "Asia/Ho_Chi_Minh")).toEqual({
      id: "s1",
      className: "Lớp TN1-A (Mẫu)",
      date: "07/12/2026",
      weekday: 1,
      startTime: "18:00",
      endTime: "19:30",
      cancelled: false,
      moved: false,
      makeup: false,
      branchName: "Chi nhánh 1 (Mẫu)",
      roomName: "Phòng 101",
      teacherName: "Cô Mẫu",
      originalDate: null,
      originalStartTime: null,
      added: null,
      roomChanged: false,
      substitute: false,
    });
  });

  it("uses the local date across midnight UTC, and 24-hour times after noon", () => {
    // 2026-12-06T17:30Z is 00:30 on Monday 07/12 in Ho Chi Minh City.
    const v = toSessionView(row({ startsAt: new Date("2026-12-06T17:30:00Z"), endsAt: new Date("2026-12-06T19:00:00Z") }), "Asia/Ho_Chi_Minh");
    expect(v).toMatchObject({ date: "07/12/2026", weekday: 1, startTime: "00:30", endTime: "02:00" });
    const late = toSessionView(row({ startsAt: new Date("2026-12-13T13:15:00Z"), endsAt: new Date("2026-12-13T14:45:00Z") }), "Asia/Ho_Chi_Minh");
    expect(late).toMatchObject({ date: "13/12/2026", weekday: 7, startTime: "20:15", endTime: "21:45" });
  });

  it("follows the tenant's time zone", () => {
    expect(toSessionView(row(), "Asia/Tokyo")).toMatchObject({ date: "07/12/2026", startTime: "20:00", endTime: "21:30" });
    expect(toSessionView(row(), "UTC")).toMatchObject({ startTime: "11:00", endTime: "12:30" });
  });

  it("marks cancelled sessions and keeps missing room and teacher empty", () => {
    expect(toSessionView(row({ status: "cancelled", roomName: null, teacherDisplayName: null }), "Asia/Ho_Chi_Minh")).toMatchObject({
      cancelled: true,
      roomName: null,
      teacherName: null,
    });
    for (const status of ["scheduled", "moved", "taught"]) expect(toSessionView(row({ status }), "UTC").cancelled).toBe(false);
  });
});

describe("toSessionView marks (#133 AC3)", () => {
  it("marks a make-up session and a moved session; a plain one has neither", () => {
    expect(toSessionView(row({ isMakeup: true }), "Asia/Ho_Chi_Minh")).toMatchObject({ makeup: true, moved: false, cancelled: false });
    expect(toSessionView(row({ status: "moved" }), "Asia/Ho_Chi_Minh")).toMatchObject({ makeup: false, moved: true, cancelled: false });
    expect(toSessionView(row({ status: "cancelled", isMakeup: true }), "Asia/Ho_Chi_Minh")).toMatchObject({ makeup: true, cancelled: true });
    expect(toSessionView(row(), "Asia/Ho_Chi_Minh")).toMatchObject({ makeup: false, moved: false });
  });
});

describe("withChange (#139 AC4)", () => {
  const tz = "Asia/Ho_Chi_Minh";
  const base = toSessionView(row(), tz);
  const change = (over: Partial<PortalSessionChange> = {}): PortalSessionChange => ({
    classSessionId: "s1",
    originalStartsAt: null,
    originalEndsAt: null,
    addedAs: null,
    roomChanged: false,
    substitute: false,
    ...over,
  });

  it("is unmarked without a change", () => {
    expect(withChange(base, undefined, tz)).toBe(base);
    expect(hasChangeMark(base)).toBe(false);
    expect(hasChangeMark(withChange(base, change(), tz))).toBe(false);
  });

  it("formats the planned start in the center's time zone", () => {
    // 16:30 UTC on 06/12 = 23:30 local the same day; 17:30 UTC = 00:30 local on 07/12.
    const a = withChange(base, change({ originalStartsAt: new Date("2026-12-06T16:30:00Z"), originalEndsAt: new Date("2026-12-06T18:00:00Z") }), tz);
    expect([a.originalDate, a.originalStartTime]).toEqual(["06/12/2026", "23:30"]);
    const b = withChange(base, change({ originalStartsAt: new Date("2026-12-06T17:30:00Z"), originalEndsAt: new Date("2026-12-06T19:00:00Z") }), tz);
    expect([b.originalDate, b.originalStartTime]).toEqual(["07/12/2026", "00:30"]);
    expect(hasChangeMark(a)).toBe(true);
  });

  it("carries added, replacement, room and substitute marks and ignores unknown values", () => {
    expect(withChange(base, change({ addedAs: "added" }), tz).added).toBe("added");
    expect(withChange(base, change({ addedAs: "replacement" }), tz).added).toBe("replacement");
    expect(withChange(base, change({ addedAs: "other" }), tz).added).toBeNull();
    const r = withChange(base, change({ roomChanged: true, substitute: true }), tz);
    expect([r.roomChanged, r.substitute, hasChangeMark(r)]).toEqual([true, true, true]);
  });
});

import { describe, expect, it } from "vitest";
import { coverWindow, leaveHasStarted, leaveOverallStatus, partViewStatus, validateLeaveRange } from "./rules";
import type { LeaveRange } from "./types";

const TODAY = "2030-03-10";
const range = (over: Partial<LeaveRange> = {}): LeaveRange => ({ startsOn: "2030-03-12", endsOn: "2030-03-14", startsTime: null, endsTime: null, ...over });

describe("validateLeaveRange", () => {
  it("accepts whole days and part days", () => {
    expect(validateLeaveRange(range(), TODAY)).toBeNull();
    expect(validateLeaveRange(range({ startsTime: "13:00", endsTime: "10:00" }), TODAY)).toBeNull(); // several days: any times
    expect(validateLeaveRange(range({ endsOn: "2030-03-12", startsTime: "08:00", endsTime: "11:30" }), TODAY)).toBeNull();
    expect(validateLeaveRange(range({ endsOn: "2030-03-12", startsTime: "08:00" }), TODAY)).toBeNull(); // to the end of the day
  });

  it("on one day the end is after the start", () => {
    const one = { endsOn: "2030-03-12" };
    expect(validateLeaveRange(range({ ...one, startsTime: "10:00", endsTime: "10:00" }), TODAY)).toEqual({ field: "endsTime", code: "validation.invalid" });
    expect(validateLeaveRange(range({ ...one, startsTime: "10:00", endsTime: "09:00" }), TODAY)).toEqual({ field: "endsTime", code: "validation.invalid" });
  });

  it("refuses an end time of 00:00 and malformed times", () => {
    expect(validateLeaveRange(range({ endsTime: "00:00" }), TODAY)).toEqual({ field: "endsTime", code: "validation.invalid" });
    expect(validateLeaveRange(range({ endsTime: "24:00" }), TODAY)).toEqual({ field: "endsTime", code: "validation.invalid" });
    expect(validateLeaveRange(range({ startsTime: "8:00" }), TODAY)).toEqual({ field: "startsTime", code: "validation.invalid" });
    expect(validateLeaveRange(range({ startsTime: "08:00:00" }), TODAY)).toEqual({ field: "startsTime", code: "validation.invalid" });
  });

  it("refuses missing, impossible and reversed days", () => {
    expect(validateLeaveRange(range({ startsOn: "" }), TODAY)?.field).toBe("startsOn");
    expect(validateLeaveRange(range({ startsOn: "2030-02-30" }), TODAY)?.field).toBe("startsOn");
    expect(validateLeaveRange(range({ endsOn: "2030-03-11" }), TODAY)?.field).toBe("endsOn");
    expect(validateLeaveRange(range({ endsOn: "not a date" }), TODAY)?.field).toBe("endsOn");
  });

  it("allows a start up to 30 days back (late sick note), not 31", () => {
    expect(validateLeaveRange(range({ startsOn: "2030-02-08", endsOn: "2030-02-08" }), TODAY)).toBeNull();
    expect(validateLeaveRange(range({ startsOn: "2030-02-07", endsOn: "2030-02-08" }), TODAY)?.field).toBe("startsOn");
  });

  it("allows at most 365 days after the first day", () => {
    expect(validateLeaveRange(range({ startsOn: "2030-03-12", endsOn: "2031-03-12" }), TODAY)).toBeNull();
    expect(validateLeaveRange(range({ startsOn: "2030-03-12", endsOn: "2031-03-13" }), TODAY)?.field).toBe("endsOn");
  });
});

describe("leaveOverallStatus", () => {
  it("is withdrawn when the request is, whatever the parts", () => {
    expect(leaveOverallStatus("withdrawn", ["pending", "approved"])).toBe("withdrawn");
    expect(leaveOverallStatus("withdrawn", [])).toBe("withdrawn");
  });
  it("is pending while any part is pending", () => {
    expect(leaveOverallStatus("active", ["pending"])).toBe("pending");
    expect(leaveOverallStatus("active", ["approved", "pending"])).toBe("pending");
    expect(leaveOverallStatus("active", ["declined", "pending", "approved"])).toBe("pending");
  });
  it("is approved or declined when all parts agree", () => {
    expect(leaveOverallStatus("active", ["approved"])).toBe("approved");
    expect(leaveOverallStatus("active", ["approved", "approved"])).toBe("approved");
    expect(leaveOverallStatus("active", ["declined", "declined"])).toBe("declined");
  });
  it("is partly approved for a mix of decisions", () => {
    expect(leaveOverallStatus("active", ["approved", "declined"])).toBe("partly_approved");
  });
});

describe("partViewStatus", () => {
  it("shows every part of a withdrawn request as withdrawn", () => {
    for (const s of ["pending", "approved", "declined"] as const) {
      expect(partViewStatus("withdrawn", s)).toBe("withdrawn");
      expect(partViewStatus("active", s)).toBe(s);
    }
  });
});

describe("leaveHasStarted", () => {
  const VN = "Asia/Ho_Chi_Minh";
  it("counts the exact start instant as started (whole day from 00:00 local)", () => {
    const r = range({ startsOn: "2030-03-12" });
    expect(leaveHasStarted(r, new Date("2030-03-11T16:59:59.999Z"), VN)).toBe(false);
    expect(leaveHasStarted(r, new Date("2030-03-11T17:00:00.000Z"), VN)).toBe(true);
  });
  it("uses the start time of a part day", () => {
    const r = range({ startsOn: "2030-03-12", endsOn: "2030-03-12", startsTime: "13:30", endsTime: "15:00" });
    expect(leaveHasStarted(r, new Date("2030-03-12T06:29:00Z"), VN)).toBe(false);
    expect(leaveHasStarted(r, new Date("2030-03-12T06:30:00Z"), VN)).toBe(true);
  });
});

describe("coverWindow (#105)", () => {
  const NOW = new Date("2030-03-12T03:00:00Z");
  it("defaults to now and 28 days", () => {
    const w = coverWindow({}, NOW)!;
    expect(w.from).toEqual(NOW);
    expect(w.to.getTime() - w.from.getTime()).toBe(28 * 86_400_000);
  });
  it("takes both ends when given, up to 92 days", () => {
    expect(coverWindow({ from: "2030-03-12T00:00:00Z", to: "2030-06-12T00:00:00Z" }, NOW)).not.toBeNull(); // exactly 92 days
    expect(coverWindow({ from: "2030-03-12T00:00:00Z", to: "2030-06-12T00:00:01Z" }, NOW)).toBeNull();
  });
  it("refuses a reversed, empty or unreadable window", () => {
    expect(coverWindow({ from: "2030-03-12T00:00:00Z", to: "2030-03-11T00:00:00Z" }, NOW)).toBeNull();
    expect(coverWindow({ from: "2030-03-12T00:00:00Z", to: "2030-03-12T00:00:00Z" }, NOW)).toBeNull();
    expect(coverWindow({ from: "nonsense" }, NOW)).toBeNull();
    expect(coverWindow({ to: "nonsense" }, NOW)).toBeNull();
  });
});

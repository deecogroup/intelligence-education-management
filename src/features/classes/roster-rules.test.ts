import { describe, expect, it } from "vitest";
import {
  canBackDateJoin,
  canOverrideMaximum,
  capacityDecision,
  defaultJoinDate,
  joinedDateBounds,
  joinedDateProblem,
  leftDateProblem,
  rosterLimit,
  type CapacityInput,
} from "./roster-rules";

describe("defaultJoinDate (issue #39 AC2)", () => {
  it("is today once the class has started", () => {
    expect(defaultJoinDate("2026-12-08", "2026-11-02")).toBe("2026-12-08");
  });
  it("is the start date of a class that has not started", () => {
    expect(defaultJoinDate("2026-12-08", "2027-01-04")).toBe("2027-01-04");
  });
  it("is that day when the class starts today", () => {
    expect(defaultJoinDate("2026-12-08", "2026-12-08")).toBe("2026-12-08");
  });
});

describe("rosterLimit", () => {
  it("is the smaller of the class maximum and the room capacity", () => {
    expect(rosterLimit(12, 10)).toBe(10);
    expect(rosterLimit(8, 10)).toBe(8);
    expect(rosterLimit(8, null)).toBe(8);
  });
});

describe("canOverrideMaximum (defaults row 24)", () => {
  it("owner and branch manager only", () => {
    expect(canOverrideMaximum("owner")).toBe(true);
    expect(canOverrideMaximum("branch_manager")).toBe(true);
    for (const r of ["sales", "accountant", "hr", "teacher"] as const) expect(canOverrideMaximum(r)).toBe(false);
  });
});

describe("capacityDecision (issue #39 AC3, defaults row 24)", () => {
  const base: CapacityInput = { current: 9, adding: 1, maxStudents: 10, roomCapacity: 12, role: "sales", hasReason: false };
  it("allows anyone up to the class maximum", () => {
    expect(capacityDecision(base)).toEqual({ ok: true, overMaximum: false });
    expect(capacityDecision({ ...base, role: "branch_manager" })).toEqual({ ok: true, overMaximum: false });
  });
  it("blocks sales past the class maximum, even with a reason", () => {
    expect(capacityDecision({ ...base, current: 10 })).toEqual({ ok: false, code: "classes.class_full" });
    expect(capacityDecision({ ...base, current: 10, hasReason: true })).toEqual({ ok: false, code: "classes.class_full" });
  });
  it("lets an owner or branch manager pass the maximum with a reason only", () => {
    for (const role of ["owner", "branch_manager"] as const) {
      expect(capacityDecision({ ...base, current: 10, role })).toEqual({ ok: false, code: "classes.override_reason_required" });
      expect(capacityDecision({ ...base, current: 10, role, hasReason: true })).toEqual({ ok: true, overMaximum: true });
    }
  });
  it("never passes the room capacity, whoever asks and with any reason", () => {
    for (const role of ["owner", "branch_manager", "sales"] as const) {
      expect(capacityDecision({ ...base, current: 12, role, hasReason: true })).toEqual({ ok: false, code: "classes.room_full" });
    }
    // Reaching the room capacity exactly is fine (with a reason past the maximum).
    expect(capacityDecision({ ...base, current: 11, role: "owner", hasReason: true })).toEqual({ ok: true, overMaximum: true });
  });
  it("counts every student of a batch", () => {
    expect(capacityDecision({ ...base, current: 8, adding: 2 })).toEqual({ ok: true, overMaximum: false });
    expect(capacityDecision({ ...base, current: 8, adding: 3 })).toEqual({ ok: false, code: "classes.class_full" });
    expect(capacityDecision({ ...base, current: 8, adding: 5, role: "owner", hasReason: true })).toEqual({ ok: false, code: "classes.room_full" });
  });
  it("a maximum above the room capacity: the room is the limit for everyone", () => {
    const big = { ...base, maxStudents: 20, roomCapacity: 12, current: 12 };
    expect(capacityDecision(big)).toEqual({ ok: false, code: "classes.room_full" });
    expect(capacityDecision({ ...big, role: "owner", hasReason: true })).toEqual({ ok: false, code: "classes.room_full" });
  });
  it("without a room only the class maximum applies", () => {
    expect(capacityDecision({ ...base, roomCapacity: null, current: 30, role: "owner", hasReason: true })).toEqual({ ok: true, overMaximum: true });
  });
});

describe("leftDateProblem (issue #39 AC4)", () => {
  it("accepts the joined date or later", () => {
    expect(leftDateProblem("2026-12-08", "2026-12-08", null)).toBeNull();
    expect(leftDateProblem("2026-12-20", "2026-12-08", null)).toBeNull();
  });
  it("refuses a left date before the joined date", () => {
    expect(leftDateProblem("2026-12-07", "2026-12-08", null)).toBe("classes.left_before_joined");
  });
  it("refuses a left date before the last session with attendance (it stays on the roster)", () => {
    expect(leftDateProblem("2026-11-20", "2026-11-02", "2026-11-25")).toBe("classes.left_before_attendance");
    expect(leftDateProblem("2026-11-25", "2026-11-02", "2026-11-25")).toBeNull();
  });
  it("a left date already set may only move earlier (a later one would bypass the capacity check)", () => {
    expect(leftDateProblem("2099-01-01", "2026-11-02", null, "2026-12-08")).toBe("classes.left_after_current");
    expect(leftDateProblem("2026-12-09", "2026-11-02", null, "2026-12-08")).toBe("classes.left_after_current");
    expect(leftDateProblem("2026-12-08", "2026-11-02", null, "2026-12-08")).toBeNull();
    expect(leftDateProblem("2026-12-01", "2026-11-02", null, "2026-12-08")).toBeNull();
  });
});

describe("joinedDateBounds and joinedDateProblem (defaults row 88)", () => {
  const today = "2026-12-08";
  it("owners and branch managers may back-date down to the class start; sales not before today", () => {
    expect(canBackDateJoin("owner")).toBe(true);
    expect(canBackDateJoin("branch_manager")).toBe(true);
    for (const r of ["sales", "accountant", "hr", "teacher"] as const) expect(canBackDateJoin(r)).toBe(false);
    expect(joinedDateBounds({ today, startDate: "2026-11-02", plannedEndDate: "2027-03-01", role: "branch_manager" })).toEqual({ min: "2026-11-02", max: "2027-03-01" });
    expect(joinedDateBounds({ today, startDate: "2026-11-02", plannedEndDate: "2027-03-01", role: "sales" })).toEqual({ min: today, max: "2027-03-01" });
    // A class that has not started: its start date for everyone.
    expect(joinedDateBounds({ today, startDate: "2027-01-04", plannedEndDate: null, role: "sales" }).min).toBe("2027-01-04");
  });
  it("no planned end date: one year after today or the class start, whichever is later", () => {
    expect(joinedDateBounds({ today, startDate: "2026-11-02", plannedEndDate: null, role: "owner" }).max).toBe("2027-12-08");
    expect(joinedDateBounds({ today, startDate: "2027-01-04", plannedEndDate: null, role: "owner" }).max).toBe("2028-01-04");
  });
  it("names the refused bound", () => {
    const sales = joinedDateBounds({ today, startDate: "2026-11-02", plannedEndDate: "2027-03-01", role: "sales" });
    expect(joinedDateProblem("2026-11-01", sales, "2026-11-02")).toEqual({ code: "classes.joined_before_start", date: "2026-11-02" });
    expect(joinedDateProblem("2026-12-07", sales, "2026-11-02")).toEqual({ code: "classes.joined_in_past", date: today });
    expect(joinedDateProblem("2027-03-02", sales, "2026-11-02")).toEqual({ code: "classes.joined_too_late", date: "2027-03-01" });
    expect(joinedDateProblem(today, sales, "2026-11-02")).toBeNull();
    expect(joinedDateProblem("2027-03-01", sales, "2026-11-02")).toBeNull();
  });
});

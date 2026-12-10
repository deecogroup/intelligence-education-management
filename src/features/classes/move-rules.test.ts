import { describe, expect, it } from "vitest";
import { addDay, defaultMovedOn, lastDayInOld, lessonGap, moveDateBounds, moveDateProblem, type MoveDateInput } from "./move-rules";

const lessons = Array.from({ length: 10 }, (_, i) => ({ sequenceNo: i + 1, title: `Bài ${i + 1}` }));

describe("lessonGap", () => {
  it("lists the lessons skipped when the new class is ahead", () => {
    const g = lessonGap(3, 6, lessons);
    expect(g.offset).toBe(2);
    expect(g.skipped.map((l) => l.sequenceNo)).toEqual([4, 5]);
    expect(g.repeated).toEqual([]);
  });
  it("lists the lessons repeated when the new class is behind", () => {
    const g = lessonGap(5, 3, lessons);
    expect(g.offset).toBe(-3);
    expect(g.repeated.map((l) => l.sequenceNo)).toEqual([3, 4, 5]);
    expect(g.skipped).toEqual([]);
  });
  it("is zero when the new class continues where the old one stopped", () => {
    expect(lessonGap(4, 5, lessons)).toEqual({ offset: 0, skipped: [], repeated: [] });
  });
  it("counts from lesson 0 when the old class has taught nothing before the date", () => {
    expect(lessonGap(undefined, 1, lessons).offset).toBe(0);
    expect(lessonGap(undefined, 3, lessons).skipped.map((l) => l.sequenceNo)).toEqual([1, 2]);
  });
  it("has nothing to compare when a session is not linked to the syllabus or the target has no session", () => {
    expect(lessonGap(null, 3, lessons).offset).toBeNull();
    expect(lessonGap(3, null, lessons).offset).toBeNull();
    expect(lessonGap(3, undefined, lessons).offset).toBeNull();
  });
  it("keeps the offset when the lesson list is shorter than the gap", () => {
    const g = lessonGap(0, 30, lessons);
    expect(g.offset).toBe(29);
    expect(g.skipped).toHaveLength(10);
  });
});

const base: MoveDateInput = {
  today: "2026-03-10",
  startDate: "2026-01-05",
  plannedEndDate: "2026-06-30",
  role: "branch_manager",
  oldJoinedOn: "2026-01-05",
  lastAttendedOn: null,
};

describe("move date bounds", () => {
  it("lets a branch manager back-date to the target start, but after the old joined date", () => {
    expect(moveDateBounds({ ...base, startDate: "2026-02-01" })).toEqual({ min: "2026-02-01", max: "2026-06-30" });
    expect(moveDateBounds({ ...base, oldJoinedOn: "2026-03-01" }).min).toBe("2026-03-02");
  });
  it("keeps sales from today onward", () => {
    expect(moveDateBounds({ ...base, role: "sales" }).min).toBe("2026-03-10");
  });
  it("starts after the last attended day of the old class", () => {
    expect(moveDateBounds({ ...base, lastAttendedOn: "2026-03-05" }).min).toBe("2026-03-06");
  });
  it("names the problem with the date", () => {
    expect(moveDateProblem("2026-01-05", base)).toEqual({ code: "classes.move_before_joined", date: "2026-01-06" });
    expect(moveDateProblem("2026-03-05", { ...base, lastAttendedOn: "2026-03-05" })).toEqual({ code: "classes.left_before_attendance", date: "2026-03-05" });
    expect(moveDateProblem("2026-01-07", { ...base, startDate: "2026-02-01" })).toEqual({ code: "classes.joined_before_start", date: "2026-02-01" });
    expect(moveDateProblem("2026-03-09", { ...base, role: "sales" })).toEqual({ code: "classes.joined_in_past", date: "2026-03-10" });
    expect(moveDateProblem("2026-07-01", base)).toEqual({ code: "classes.joined_too_late", date: "2026-06-30" });
    expect(moveDateProblem("2026-03-11", base)).toBeNull();
  });
  it("defaults to today or the target start, kept inside the range", () => {
    expect(defaultMovedOn(base)).toBe("2026-03-10");
    expect(defaultMovedOn({ ...base, startDate: "2026-04-01" })).toBe("2026-04-01");
    expect(defaultMovedOn({ ...base, oldJoinedOn: "2026-03-10" })).toBe("2026-03-11");
  });
  it("the last day in the old class is the day before", () => {
    expect(lastDayInOld("2026-03-01")).toBe("2026-02-28");
    expect(addDay("2026-12-31", 1)).toBe("2027-01-01");
  });
});

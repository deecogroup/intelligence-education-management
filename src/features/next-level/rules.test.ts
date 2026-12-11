import { describe, expect, it } from "vitest";
import { availableFrom, defaultTicked, lastSessionDate, nextLevelState, proposedStartDate, suggestCode, suggestName, type StateFacts } from "./rules";

const facts = (over: Partial<StateFacts> = {}): StateFacts => ({
  classStatus: "open",
  lastSessionDate: "2027-01-25",
  leadDays: 28,
  hasNextCourse: true,
  hasSuccessor: false,
  today: "2026-12-01",
  ...over,
});

describe("last session date and the day the proposal appears", () => {
  it("takes the latest local date; none without sessions", () => {
    expect(lastSessionDate(["2027-01-04", "2027-01-25", "2027-01-11"])).toBe("2027-01-25");
    expect(lastSessionDate([])).toBeNull();
  });
  it("is the last date minus the lead days, across a month boundary", () => {
    expect(availableFrom("2027-01-25", 28)).toBe("2026-12-28");
    expect(availableFrom("2027-01-25", null)).toBeNull();
    expect(availableFrom(null, 28)).toBeNull();
  });
});

describe("state", () => {
  it("is not_yet the day before availableFrom and due on it", () => {
    expect(nextLevelState(facts({ today: "2026-12-27" }))).toBe("not_yet");
    expect(nextLevelState(facts({ today: "2026-12-28" }))).toBe("due");
  });
  it("stays due after the last session while the class is open or planned", () => {
    expect(nextLevelState(facts({ today: "2027-02-10" }))).toBe("due");
    expect(nextLevelState(facts({ today: "2027-02-10", classStatus: "planned" }))).toBe("due");
  });
  it("is none when finished or cancelled, without a session, setting or next course", () => {
    expect(nextLevelState(facts({ classStatus: "finished", today: "2027-01-01" }))).toBe("none");
    expect(nextLevelState(facts({ classStatus: "cancelled", today: "2027-01-01" }))).toBe("none");
    expect(nextLevelState(facts({ lastSessionDate: null }))).toBe("none");
    expect(nextLevelState(facts({ leadDays: null }))).toBe("none");
    expect(nextLevelState(facts({ hasNextCourse: false }))).toBe("none");
  });
  it("is confirmed when a live successor exists, whatever the date", () => {
    expect(nextLevelState(facts({ hasSuccessor: true }))).toBe("confirmed");
    expect(nextLevelState(facts({ hasSuccessor: true, today: "2027-03-01" }))).toBe("confirmed");
    expect(nextLevelState(facts({ hasSuccessor: true, hasNextCourse: false }))).toBe("none");
  });
});

describe("start date", () => {
  it("is the first pattern day after the last session, across a week", () => {
    // 2027-01-25 is a Monday; the pattern has Monday (1) and Wednesday (3).
    expect(proposedStartDate("2027-01-25", [{ weekday: 1 }, { weekday: 3 }])).toBe("2027-01-27");
    // Last session on a Wednesday: the next Monday.
    expect(proposedStartDate("2027-01-27", [{ weekday: 1 }, { weekday: 3 }])).toBe("2027-02-01");
    // A single weekly slot: the same weekday a week later.
    expect(proposedStartDate("2027-01-25", [{ weekday: 1 }])).toBe("2027-02-01");
  });
  it("is not before the given day (after the last session has passed) and works without a pattern", () => {
    expect(proposedStartDate("2027-01-25", [{ weekday: 1 }], "2027-02-10")).toBe("2027-02-15");
    expect(proposedStartDate("2027-01-25", [])).toBe("2027-01-26");
  });
});

describe("code, name and default ticks", () => {
  it("suggests -2, then -3 and so on, and keeps the code within 30 characters", () => {
    expect(suggestCode("TN1-A", ["TN1-A"])).toBe("TN1-A-2");
    expect(suggestCode("TN1-A", ["TN1-A-2", "tn1-a-3"])).toBe("TN1-A-4");
    const long = "A".repeat(30);
    const code = suggestCode(long, []);
    expect(code).toHaveLength(30);
    expect(code.endsWith("-2")).toBe(true);
  });
  it("names the class after the next course and the class, cut to 120", () => {
    expect(suggestName("Giao tiếp B1", "Lớp A")).toBe("Giao tiếp B1 – Lớp A");
    expect(suggestName("x".repeat(100), "y".repeat(100))).toHaveLength(120);
  });
  it("ticks students whose renewal is not lost and who are not already waiting or placed", () => {
    expect(defaultTicked({ renewalStatus: null, waiting: false, placed: false })).toBe(true);
    expect(defaultTicked({ renewalStatus: "due", waiting: false, placed: false })).toBe(true);
    expect(defaultTicked({ renewalStatus: "lost", waiting: false, placed: false })).toBe(false);
    expect(defaultTicked({ renewalStatus: null, waiting: true, placed: false })).toBe(false);
    expect(defaultTicked({ renewalStatus: "renewed", waiting: false, placed: true })).toBe(false);
  });
});

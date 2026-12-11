import { describe, expect, it } from "vitest";
import { candidateProblem, crossedMinimum, defaultOfferSelection, freePlaces, minimumReached, queueOrder } from "./rules";

describe("crossedMinimum", () => {
  it("is true only when the add takes the count from below the minimum to at or above it", () => {
    expect(crossedMinimum({ before: 2, after: 3, minStudents: 3 })).toBe(true);
    expect(crossedMinimum({ before: 0, after: 5, minStudents: 3 })).toBe(true);
    expect(crossedMinimum({ before: 3, after: 4, minStudents: 3 })).toBe(false);
    expect(crossedMinimum({ before: 0, after: 2, minStudents: 3 })).toBe(false);
  });
  it("never crosses when the class has no minimum", () => {
    expect(crossedMinimum({ before: 0, after: 50, minStudents: null })).toBe(false);
    expect(minimumReached(50, null)).toBe(false);
  });
  it("reached means at or above the minimum", () => {
    expect(minimumReached(2, 3)).toBe(false);
    expect(minimumReached(3, 3)).toBe(true);
  });
});

describe("default offer selection", () => {
  const queue = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  it("takes the first entries up to the free places", () => {
    expect(defaultOfferSelection(queue, 10, 8)).toEqual(["a", "b"]);
    expect(defaultOfferSelection(queue, 10, 0)).toEqual(["a", "b", "c", "d"]);
  });
  it("selects nothing for a full or over-full class", () => {
    expect(freePlaces(10, 12)).toBe(0);
    expect(defaultOfferSelection(queue, 10, 10)).toEqual([]);
  });
});

describe("queueOrder", () => {
  it("sorts by added time, then id", () => {
    const sorted = queueOrder([
      { id: "b", addedAt: "2030-01-02T00:00:00Z" },
      { id: "z", addedAt: "2030-01-01T00:00:00Z" },
      { id: "a", addedAt: "2030-01-02T00:00:00Z" },
    ]);
    expect(sorted.map((e) => e.id)).toEqual(["z", "a", "b"]);
  });
});

describe("candidateProblem", () => {
  const ok = { studentBranchId: "b1", classBranchId: "b1", studentStatus: "lead" as const, alreadyWaiting: false, onRoster: false };
  it("accepts a lead or an enrolled student of the class's branch", () => {
    expect(candidateProblem(ok)).toBeNull();
    expect(candidateProblem({ ...ok, studentStatus: "enrolled" })).toBeNull();
  });
  it("refuses other branches, left students, duplicates and roster members, in that order", () => {
    expect(candidateProblem({ ...ok, studentBranchId: "b2", studentStatus: "left", alreadyWaiting: true })).toBe("waiting_list.student_other_branch");
    expect(candidateProblem({ ...ok, studentStatus: "left", alreadyWaiting: true })).toBe("waiting_list.student_left");
    expect(candidateProblem({ ...ok, alreadyWaiting: true, onRoster: true })).toBe("waiting_list.already_waiting");
    expect(candidateProblem({ ...ok, onRoster: true })).toBe("waiting_list.already_in_class");
  });
});

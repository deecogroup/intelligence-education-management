import { describe, expect, it } from "vitest";
import { groupOptionsByDay, seatsLeft, sortMakeupOptions } from "./makeup-rules";

const o = (id: string, startsAt: string, sameLesson: boolean, classCode = "A1") => ({
  classSessionId: id,
  startsAt,
  sameLesson,
  classCode,
  day: startsAt.slice(0, 10),
});

describe("make-up session options (#126 AC1)", () => {
  it("lists the same lesson first, then by start, class code and id", () => {
    const sorted = sortMakeupOptions([
      o("4", "2027-03-02T10:00:00Z", false),
      o("2", "2027-03-03T10:00:00Z", true),
      o("1", "2027-03-05T10:00:00Z", true, "B1"),
      o("3", "2027-03-05T10:00:00Z", true, "A1"),
      o("5", "2027-03-01T10:00:00Z", false),
    ]);
    expect(sorted.map((x) => x.classSessionId)).toEqual(["2", "3", "1", "5", "4"]);
  });

  it("does not change its input", () => {
    const input = [o("b", "2027-03-02T10:00:00Z", false), o("a", "2027-03-01T10:00:00Z", true)];
    sortMakeupOptions(input);
    expect(input.map((x) => x.classSessionId)).toEqual(["b", "a"]);
  });

  it("counts seats left and never goes below zero", () => {
    expect(seatsLeft({ count: 7, limit: 10 })).toBe(3);
    expect(seatsLeft({ count: 12, limit: 10 })).toBe(0);
  });

  it("groups by local day keeping the order", () => {
    const groups = groupOptionsByDay([o("1", "2027-03-02T01:00:00Z", true), o("2", "2027-03-02T09:00:00Z", false), o("3", "2027-03-04T01:00:00Z", false)]);
    expect(groups.map((g) => [g.day, g.items.length])).toEqual([
      ["2027-03-02", 2],
      ["2027-03-04", 1],
    ]);
    expect(groupOptionsByDay([])).toEqual([]);
  });
});

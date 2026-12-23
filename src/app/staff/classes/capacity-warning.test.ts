import { describe, expect, it } from "vitest";
import type { Clash } from "@/features/clashes/types";
import { mergeCapacityWarning } from "./capacity-warning";

const cap = (n: number, count: number, severity: "block" | "warning" = "warning"): Clash => ({
  key: `c${n}`,
  date: `2027-03-0${n}`,
  startsAt: `2027-03-0${n}T11:00:00.000Z`,
  endsAt: `2027-03-0${n}T12:30:00.000Z`,
  kind: "capacity",
  severity,
  count,
  maxStudents: 14,
  roomCapacity: 12,
});
const other: Clash = { key: "o", date: "2027-03-01", startsAt: "2027-03-01T11:00:00.000Z", endsAt: "2027-03-01T12:30:00.000Z", kind: "teacher_unavailable", severity: "warning", teacherId: "t1", reason: "outside_hours" };
const report = (clashes: Clash[]) => ({ clashes, canOverride: true });

describe("mergeCapacityWarning (#553)", () => {
  it("both apply: the panel line is gone, the merged text takes the highest head count", () => {
    const out = mergeCapacityWarning(true, report([cap(1, 13), cap(2, 15), other]));
    expect(out.keptOverCount).toBe(15);
    expect(out.panelReport?.clashes).toEqual([other]);
  });
  it("only the form warning (no roster over the room): nothing merged, panel untouched", () => {
    const r = report([other]);
    expect(mergeCapacityWarning(true, r)).toEqual({ keptOverCount: null, panelReport: r });
    expect(mergeCapacityWarning(true, null)).toEqual({ keptOverCount: null, panelReport: null });
  });
  it("only the server warning (maximum not above the room): the panel keeps its line", () => {
    const r = report([cap(1, 13)]);
    expect(mergeCapacityWarning(false, r)).toEqual({ keptOverCount: null, panelReport: r });
  });
  it("a blocking capacity refusal or a count within the room stays in the panel", () => {
    const r = report([cap(1, 13, "block"), cap(2, 12)]);
    expect(mergeCapacityWarning(true, r)).toEqual({ keptOverCount: null, panelReport: r });
  });
});

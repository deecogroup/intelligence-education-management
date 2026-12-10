import { describe, expect, it } from "vitest";
import type { Clash } from "@/features/clashes/types";
import type { PlanSlot } from "@/features/classes/plan";
import { clashesByKey, closedOn, planReplacements, problemsOf } from "./replan-plan";
import { FLAGGING_PROBLEMS, needsFlag } from "./replan-types";
import { SESSION_FLAG_PROBLEMS } from "@/lib/audit/actions";

const VN = "Asia/Ho_Chi_Minh";
const at = (date: string, time: string) => new Date(new Date(`${date}T${time}:00Z`).getTime() - 7 * 3600_000);
// Mondays and Wednesdays at 18:00 (2030-03-04 is a Monday).
const slots: PlanSlot[] = [
  { weekday: 1, startTime: "18:00", endTime: "19:30", timeZone: VN },
  { weekday: 3, startTime: "18:00", endTime: "19:30", timeZone: VN },
];
const BRANCH = "b1";
const session = (id: string, date: string, status = "scheduled") => ({ id, startsAt: at(date, "18:00"), status });
const all = [session("s1", "2030-03-04"), session("s2", "2030-03-06"), session("s3", "2030-03-11"), session("s4", "2030-03-13")];
const day = (r: { slot: { startsAt: Date } | null }[], i: number) => r[i].slot?.startsAt.toISOString();

describe("planReplacements", () => {
  it("one session: the next slot after the class's last session", () => {
    const r = planReplacements({ affected: [all[0]], all, slots, branchId: BRANCH, closures: [{ branchId: BRANCH, startDate: "2030-03-04", endDate: "2030-03-04" }] });
    expect(day(r, 0)).toBe(at("2030-03-18", "18:00").toISOString());
  });

  it("two sessions: consecutive slots after the last one", () => {
    const r = planReplacements({ affected: [all[1], all[0]], all, slots, branchId: BRANCH, closures: [{ branchId: null, startDate: "2030-03-04", endDate: "2030-03-06" }] });
    expect(r.map((x) => x.id)).toEqual(["s1", "s2"]);
    expect([day(r, 0), day(r, 1)]).toEqual([at("2030-03-18", "18:00").toISOString(), at("2030-03-20", "18:00").toISOString()]);
  });

  it("three sessions: the third follows the second, by pattern, whatever the order given", () => {
    const r = planReplacements({
      affected: [all[2], all[0], all[1]],
      all,
      slots,
      branchId: BRANCH,
      closures: [{ branchId: BRANCH, startDate: "2030-03-04", endDate: "2030-03-11" }],
    });
    // s4 (13 Mar) is the last standing session: the replacements start on 18 March.
    expect(r.map((x) => day(r, r.indexOf(x)))).toEqual([at("2030-03-18", "18:00"), at("2030-03-20", "18:00"), at("2030-03-25", "18:00")].map((d) => d.toISOString()));
  });

  it("skips a closure inside the walk, of the center or the branch, but not another branch's", () => {
    const closures = [
      { branchId: null, startDate: "2030-03-04", endDate: "2030-03-06" },
      { branchId: BRANCH, startDate: "2030-03-18", endDate: "2030-03-20" },
      { branchId: "other", startDate: "2030-03-25", endDate: "2030-03-27" },
    ];
    const r = planReplacements({ affected: [all[0]], all, slots, branchId: BRANCH, closures });
    expect(day(r, 0)).toBe(at("2030-03-25", "18:00").toISOString());
  });

  it("a month-based class (as many sessions as slots) walks the same way", () => {
    const month = Array.from({ length: 8 }, (_, i) => ({ id: `m${i}`, startsAt: at(i % 2 === 0 ? `2030-03-${String(4 + 7 * (i / 2)).padStart(2, "0")}` : `2030-03-${String(6 + 7 * ((i - 1) / 2)).padStart(2, "0")}`, "18:00"), status: "scheduled" }));
    const r = planReplacements({ affected: [month[0]], all: month, slots, branchId: BRANCH, closures: [{ branchId: BRANCH, startDate: "2030-03-04", endDate: "2030-03-04" }] });
    // The last session is Wednesday 27 March: the replacement is Monday 1 April.
    expect(day(r, 0)).toBe(at("2030-04-01", "18:00").toISOString());
  });

  it("starts that a cancelled session already has are not reused; cancelled sessions do not count as the last", () => {
    const withCancelled = [...all, session("s5", "2030-03-18", "cancelled")];
    const r = planReplacements({ affected: [all[0]], all: withCancelled, slots, branchId: BRANCH, closures: [] });
    // Last standing: s4 (13 Mar); 18 Mar is taken by the cancelled s5: the next free slot is 20 Mar.
    expect(day(r, 0)).toBe(at("2030-03-20", "18:00").toISOString());
  });

  it("with nothing left standing, starts after the first affected session", () => {
    const only = [all[0], all[1]];
    const r = planReplacements({ affected: only, all: only, slots, branchId: BRANCH, closures: [{ branchId: BRANCH, startDate: "2030-03-04", endDate: "2030-03-06" }] });
    expect([day(r, 0), day(r, 1)]).toEqual([at("2030-03-11", "18:00").toISOString(), at("2030-03-13", "18:00").toISOString()]);
  });

  it("no slot at all (no pattern, or every day closed within the horizon): null, and the rest stay null", () => {
    expect(planReplacements({ affected: [all[0]], all, slots: [], branchId: BRANCH, closures: [] })).toEqual([{ id: "s1", slot: null }]);
    const r = planReplacements({ affected: [all[0], all[1]], all, slots, branchId: BRANCH, closures: [{ branchId: null, startDate: "2030-03-04", endDate: "2100-01-01" }] });
    expect(r.map((x) => x.slot)).toEqual([null, null]);
  });
});

const clash = (kind: Clash["kind"], severity: Clash["severity"] = "override", key = "k"): Clash => ({ kind, severity, key, date: "2030-03-18", startsAt: "", endsAt: "" }) as unknown as Clash;

describe("problemsOf", () => {
  it("maps every kind except a capacity warning, adds no_room / no_teacher, in the fixed order", () => {
    expect(problemsOf([clash("student"), clash("teacher"), clash("capacity", "warning")], { hasRoom: true, hasTeacher: true })).toEqual(["teacher", "student"]);
    expect(problemsOf([clash("capacity", "block"), clash("closed_day", "warning")], { hasRoom: true, hasTeacher: true })).toEqual(["closed_day", "capacity"]);
    expect(problemsOf([clash("room", "block"), clash("teacher_unavailable", "warning")], { hasRoom: false, hasTeacher: false })).toEqual(["teacher_unavailable", "room", "no_room", "no_teacher"]);
    expect(problemsOf([], { hasRoom: true, hasTeacher: true })).toEqual([]);
  });
  it("flags only block / override clashes and a missing room or teacher; warnings alone never flag (AC3)", () => {
    // The seed teacher's hours (a weekday morning) make most evening replacements `teacher_unavailable`.
    expect(needsFlag(problemsOf([clash("teacher_unavailable", "warning")], { hasRoom: true, hasTeacher: true }))).toBe(false);
    expect(needsFlag(problemsOf([clash("closed_day", "warning"), clash("capacity", "warning")], { hasRoom: true, hasTeacher: true }))).toBe(false);
    expect(needsFlag([])).toBe(false);
    for (const kind of ["teacher", "student"] as const) expect(needsFlag(problemsOf([clash(kind), clash("teacher_unavailable", "warning")], { hasRoom: true, hasTeacher: true }))).toBe(true);
    expect(needsFlag(problemsOf([clash("room", "block")], { hasRoom: true, hasTeacher: true }))).toBe(true);
    expect(needsFlag(problemsOf([clash("capacity", "block")], { hasRoom: true, hasTeacher: true }))).toBe(true);
    expect(needsFlag(problemsOf([], { hasRoom: false, hasTeacher: true }))).toBe(true);
    expect(needsFlag(problemsOf([], { hasRoom: true, hasTeacher: false }))).toBe(true);
    // Every problem is either a flagging one or one of the two warnings.
    expect(SESSION_FLAG_PROBLEMS.filter((p) => !(FLAGGING_PROBLEMS as readonly string[]).includes(p))).toEqual(["teacher_unavailable", "closed_day"]);
  });
  it("groups by key and checks closed days", () => {
    expect([...clashesByKey([clash("teacher", "override", "a"), clash("room", "block", "a"), clash("student", "override", "b")])].map(([k, v]) => [k, v.length])).toEqual([["a", 2], ["b", 1]]);
    expect(closedOn("2030-03-05", "b1", [{ branchId: "b1", startDate: "2030-03-04", endDate: "2030-03-06" }])).toBe(true);
    expect(closedOn("2030-03-05", "b1", [{ branchId: "b2", startDate: "2030-03-04", endDate: "2030-03-06" }])).toBe(false);
  });
});

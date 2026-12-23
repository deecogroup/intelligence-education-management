import { describe, expect, it } from "vitest";
import { candidateAvailability, candidateClashes, isSuggested, levelMatch, rankCandidates, substituteEditable } from "./rules";
import type { SubstituteCandidate, TimetableItem } from "./types";

describe("levelMatch (defaults row 55)", () => {
  it("matches trimmed, NFC, case-insensitive tags", () => {
    expect(levelMatch("A1", ["a1"])).toBe("match");
    expect(levelMatch("  Trung cấp ", ["Sơ cấp", "TRUNG CẤP"])).toBe("match");
    // decomposed vs precomposed Vietnamese letters
    expect(levelMatch("Sơ cấp".normalize("NFD"), ["Sơ cấp".normalize("NFC")])).toBe("match");
  });
  it("a teacher with no levels teaches every level", () => {
    expect(levelMatch("B2", [])).toBe("any_level");
    expect(levelMatch("B2", ["", "  "])).toBe("any_level");
  });
  it("a course with no level matches every teacher", () => {
    expect(levelMatch(null, ["A1"])).toBe("no_course_level");
    expect(levelMatch("  ", [])).toBe("no_course_level");
  });
  it("another level is a mismatch", () => {
    expect(levelMatch("B2", ["A1", "A2"])).toBe("mismatch");
  });
});

const tuesday = { date: "2027-03-02", weekday: 2, startTime: "09:00", endTime: "10:30" };
const row = (o: Partial<Parameters<typeof candidateAvailability>[0][number]> = {}) => ({
  atSessionBranch: true,
  weekday: 2,
  kind: "available" as const,
  startTime: "08:00:00",
  endTime: "12:00:00",
  validFrom: "2027-01-01",
  validTo: null,
  ...o,
});

describe("candidateAvailability", () => {
  it("no rows at all is not recorded (counts as available, row 225)", () => {
    expect(candidateAvailability([], tuesday)).toBe("not_recorded");
  });
  it("inside an available range is available", () => {
    expect(candidateAvailability([row()], tuesday)).toBe("available");
  });
  it("outside the ranges, or another weekday only, is outside hours", () => {
    expect(candidateAvailability([row({ startTime: "13:00:00", endTime: "17:00:00" })], tuesday)).toBe("outside_hours");
    expect(candidateAvailability([row({ weekday: 3 })], tuesday)).toBe("outside_hours");
  });
  it("a day off of that weekday is day off", () => {
    expect(candidateAvailability([row(), row({ kind: "day_off", startTime: null, endTime: null })], tuesday)).toBe("day_off");
  });
  it("uses the rows at the session's branch when there are any, otherwise all rows", () => {
    // Free at this branch, a day off elsewhere: the branch's own rows decide.
    const here = row();
    const elsewhere = row({ atSessionBranch: false, kind: "day_off", startTime: null, endTime: null });
    expect(candidateAvailability([here, elsewhere], tuesday)).toBe("available");
    // Only rows elsewhere: they decide.
    expect(candidateAvailability([elsewhere], tuesday)).toBe("day_off");
    expect(candidateAvailability([row({ atSessionBranch: false })], tuesday)).toBe("available");
  });
  it("a day off that covers part of the lesson counts", () => {
    expect(candidateAvailability([row(), row({ kind: "day_off", startTime: "10:00:00", endTime: "11:00:00" })], tuesday)).toBe("day_off");
  });
});

describe("candidateClashes (travel buffer, defaults row 12)", () => {
  const at = (h: number, m = 0) => new Date(Date.UTC(2027, 2, 2, h, m));
  const session = { id: "s", startsAt: at(2), endsAt: at(3, 30), branchId: "b1" };
  const item = (o: Partial<TimetableItem>): TimetableItem => ({
    teacherId: "t",
    kind: "teacher",
    startsAt: at(4),
    endsAt: at(5),
    branchId: "b2",
    classSessionId: "x",
    status: "scheduled",
    ...o,
  });
  it("overlap anywhere clashes", () => {
    expect(candidateClashes(session, [item({ startsAt: at(3), endsAt: at(4), branchId: "b1" })], 30)).toEqual([{ otherBranch: false, travel: false }]);
    expect(candidateClashes(session, [item({ startsAt: at(3), endsAt: at(4) })], 30)).toEqual([{ otherBranch: true, travel: false }]);
  });
  it("at another branch: 29 minutes apart clashes, 30 and 31 do not", () => {
    expect(candidateClashes(session, [item({ startsAt: at(3, 59), endsAt: at(5) })], 30)).toEqual([{ otherBranch: true, travel: true }]);
    expect(candidateClashes(session, [item({ startsAt: at(4), endsAt: at(5) })], 30)).toEqual([]);
    expect(candidateClashes(session, [item({ startsAt: at(4, 1), endsAt: at(5) })], 30)).toEqual([]);
    // before the session, too
    expect(candidateClashes(session, [item({ startsAt: at(0), endsAt: at(1, 31) })], 30)).toEqual([{ otherBranch: true, travel: true }]);
    expect(candidateClashes(session, [item({ startsAt: at(0), endsAt: at(1, 30) })], 30)).toEqual([]);
  });
  it("back to back at the same branch is fine", () => {
    expect(candidateClashes(session, [item({ startsAt: at(3, 30), endsAt: at(5), branchId: "b1" })], 30)).toEqual([]);
  });
  it("drops replaced slots, cancelled sessions and the session itself", () => {
    const overlapping = { startsAt: at(2), endsAt: at(3) };
    expect(candidateClashes(session, [item({ ...overlapping, kind: "replaced" })], 30)).toEqual([]);
    expect(candidateClashes(session, [item({ ...overlapping, status: "cancelled" })], 30)).toEqual([]);
    expect(candidateClashes(session, [item({ ...overlapping, classSessionId: "s", kind: "substitute" })], 30)).toEqual([]);
    expect(candidateClashes(session, [item({ ...overlapping, kind: "busy", classSessionId: null, status: null })], 30)).toHaveLength(1);
  });
});

const cand = (o: Partial<SubstituteCandidate> = {}): SubstituteCandidate => ({
  teacherId: o.fullName ?? "t",
  fullName: "An",
  levels: [],
  levelMatch: "match",
  availability: "available",
  clashes: [],
  atBranch: true,
  otherBranch: false,
  homeBranchName: null,
  needsBranch: false,
  noPayRate: null,
  canAssign: true,
  current: false,
  suggested: true,
  ...o,
});

describe("isSuggested", () => {
  const base = cand();
  it("needs no clash, availability, a level that is not another, and assignable", () => {
    expect(isSuggested(base)).toBe(true);
    expect(isSuggested({ ...base, availability: "not_recorded" })).toBe(true);
    expect(isSuggested({ ...base, levelMatch: "any_level" })).toBe(true);
    expect(isSuggested({ ...base, clashes: [{ otherBranch: true, travel: true }] })).toBe(false);
    expect(isSuggested({ ...base, availability: "outside_hours" })).toBe(false);
    expect(isSuggested({ ...base, availability: "day_off" })).toBe(false);
    expect(isSuggested({ ...base, levelMatch: "mismatch" })).toBe(false);
    expect(isSuggested({ ...base, canAssign: false })).toBe(false);
  });
});

describe("rankCandidates", () => {
  it("puts suggested first, then home at the branch, teaching there, needing the branch", () => {
    const list = [
      cand({ fullName: "Needs branch", atBranch: false, needsBranch: true, otherBranch: true }),
      cand({ fullName: "Other home", otherBranch: true }),
      cand({ fullName: "Home" }),
      cand({ fullName: "Busy", suggested: false, clashes: [{ otherBranch: false, travel: false }] }),
    ];
    const { suggested, others } = rankCandidates(list);
    expect(suggested.map((c) => c.fullName)).toEqual(["Home", "Other home", "Needs branch"]);
    expect(others.map((c) => c.fullName)).toEqual(["Busy"]);
  });
  it("then level, availability, fewer clashes, then name in Vietnamese order", () => {
    const list = [
      cand({ fullName: "Any", levelMatch: "any_level" }),
      cand({ fullName: "Match", levelMatch: "match", availability: "not_recorded" }),
      cand({ fullName: "Match free", levelMatch: "match" }),
      cand({ fullName: "Đào" }),
      cand({ fullName: "Dũng" }),
    ];
    expect(rankCandidates(list).suggested.map((c) => c.fullName)).toEqual(["Dũng", "Đào", "Match free", "Match", "Any"]);
    const others = rankCandidates([
      cand({ fullName: "Two", suggested: false, clashes: [{ otherBranch: false, travel: false }, { otherBranch: false, travel: false }] }),
      cand({ fullName: "One", suggested: false, clashes: [{ otherBranch: false, travel: false }] }),
      cand({ fullName: "Off", suggested: false, availability: "day_off" }),
      cand({ fullName: "Outside", suggested: false, availability: "outside_hours" }),
    ]).others;
    expect(others.map((c) => c.fullName)).toEqual(["One", "Two", "Outside", "Off"]);
  });
});

describe("substituteEditable (defaults row 251)", () => {
  const now = new Date("2027-03-01T00:00:00Z");
  const ok = { status: "scheduled", endsAt: new Date("2027-03-02T03:00:00Z"), hasRecords: false, classStatus: "open" };
  it("scheduled or moved, not ended, no records, class planned or open", () => {
    expect(substituteEditable(ok, now)).toBe(true);
    expect(substituteEditable({ ...ok, status: "moved", classStatus: "planned" }, now)).toBe(true);
    expect(substituteEditable({ ...ok, status: "taught" }, now)).toBe(false);
    expect(substituteEditable({ ...ok, status: "cancelled" }, now)).toBe(false);
    expect(substituteEditable({ ...ok, hasRecords: true }, now)).toBe(false);
    expect(substituteEditable({ ...ok, classStatus: "finished" }, now)).toBe(false);
    expect(substituteEditable({ ...ok, classStatus: "cancelled" }, now)).toBe(false);
    expect(substituteEditable(ok, new Date("2027-03-02T03:00:00Z"))).toBe(false);
    expect(substituteEditable(ok, new Date("2027-03-02T02:59:59Z"))).toBe(true);
  });
});

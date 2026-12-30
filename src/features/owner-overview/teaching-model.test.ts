import { describe, expect, it } from "vitest";
import { attendanceRate, avgStudentsPerSession, buildTeachingOverview, consentRate, fillRate, isEmptyTeaching, roomUsage, sameDayReportRate, zaloLinkRate, zeroTeaching, type ParentFlows, type TeachingFlows } from "./teaching-model";
import { overviewMonths } from "./params";

const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const branches = [
  { id: A, name: "Chi nhánh A" },
  { id: B, name: "Chi nhánh B" },
];
const MONTH = "2026-11";

const cell = (month: string, branchId: string, over: Partial<TeachingFlows["teaching"]["cells"][number]> = {}) => ({ month, branchId, sessions: 0, placeSum: 0, capacitySum: 0, cancelled: 0, cancelledClosure: 0, substituted: 0, roomMinutesUsed: 0, rooms: 0, openDays: 0, ...over });
const care = (month: string, branchId: string, over: Partial<TeachingFlows["care"]["cells"][number]> = {}) => ({ month, branchId, marks: 0, attended: 0, reportDays: 0, reportSameDay: 0, makeupOutstanding: 0, makeupExpired: 0, ...over });
const noParents: ParentFlows = { portal: { cells: [], combined: [] }, consent: { cells: [], combined: [] }, zalo: null };
const flows = (t: TeachingFlows["teaching"]["cells"], c: TeachingFlows["care"]["cells"] = [], hours = 42): TeachingFlows => ({ teaching: { cells: t }, care: { cells: c }, roomOpenHoursPerWeek: hours });

describe("rate helpers", () => {
  it("work out a percent with one decimal from counts and are null without a denominator", () => {
    const f = zeroTeaching();
    for (const rate of [fillRate, roomUsage, attendanceRate, sameDayReportRate, consentRate]) expect(rate(f)).toBeNull();
    expect(avgStudentsPerSession(f)).toBeNull();
    f.placeSum = 412;
    f.capacitySum = 520;
    f.attended = 2;
    f.marks = 3;
    f.reportSameDay = 1;
    f.reportDays = 8;
    f.consentRecorded = 6;
    f.active = 7;
    f.sessions = 40;
    expect(fillRate(f)).toBe(79.2);
    expect(attendanceRate(f)).toBe(66.7);
    expect(sameDayReportRate(f)).toBe(12.5);
    expect(consentRate(f)).toBe(85.7);
    expect(avgStudentsPerSession(f)).toBe(10.3);
  });

  it("room usage can pass 100 and is 0 with minutes open but none used", () => {
    const f = zeroTeaching();
    f.roomMinutesOpen = 600;
    expect(roomUsage(f)).toBe(0);
    f.roomMinutesUsed = 750;
    expect(roomUsage(f)).toBe(125);
  });
});

describe("buildTeachingOverview", () => {
  it("builds 13 months by default, oldest first, provisional only for the current month", () => {
    const o = buildTeachingOverview({ month: MONTH, currentMonth: MONTH, branches, teaching: flows([]), parents: noParents });
    expect(o.months.map((m) => m.month)).toEqual(overviewMonths(MONTH));
    expect(o.months).toHaveLength(13);
    expect(o.months.filter((m) => m.provisional).map((m) => m.month)).toEqual([MONTH]);
    expect(buildTeachingOverview({ month: MONTH, currentMonth: "2026-12", branches, teaching: flows([]), parents: noParents }).months.some((m) => m.provisional)).toBe(false);
  });

  it("builds only the months asked for (the comparison uses one)", () => {
    const o = buildTeachingOverview({ month: MONTH, currentMonth: MONTH, months: [MONTH], branches, teaching: flows([]), parents: noParents });
    expect(o.months.map((m) => m.month)).toEqual([MONTH]);
  });

  it("works combined rates from summed counts, never from the branch rates", () => {
    const o = buildTeachingOverview({
      month: MONTH,
      currentMonth: "2026-12",
      months: [MONTH],
      branches,
      teaching: flows([cell(MONTH, A, { sessions: 1, placeSum: 1, capacitySum: 1 }), cell(MONTH, B, { sessions: 3, placeSum: 1, capacitySum: 9 })], [care(MONTH, A, { marks: 1, attended: 1 }), care(MONTH, B, { marks: 9, attended: 0 })]),
      parents: noParents,
    });
    const m = o.months[0];
    expect(fillRate(m.byBranch[A])).toBe(100);
    expect(fillRate(m.byBranch[B])).toBe(11.1);
    expect(fillRate(m.total)).toBe(20); // 2 / 10, not (100 + 11.1) / 2
    expect(attendanceRate(m.total)).toBe(10);
    expect(m.total.sessions).toBe(4);
  });

  it("room minutes open = rooms x open days x hours a week x 60 / 7, with a closure taking days away", () => {
    const o = buildTeachingOverview({
      month: MONTH,
      currentMonth: "2026-12",
      months: [MONTH],
      branches,
      // A: 2 rooms, 30 open days; B: 1 room, 26 open days (a closure of 4 days): hours = 42.
      teaching: flows([cell(MONTH, A, { rooms: 2, openDays: 30, roomMinutesUsed: 20_000 }), cell(MONTH, B, { rooms: 1, openDays: 26, roomMinutesUsed: 100 })]),
      parents: noParents,
    });
    expect(o.months[0].byBranch[A].roomMinutesOpen).toBe(2 * 30 * 42 * 60 / 7);
    expect(o.months[0].byBranch[B].roomMinutesOpen).toBe(Math.round((26 * 42 * 60) / 7));
    expect(o.months[0].total.roomMinutesOpen).toBe(o.months[0].byBranch[A].roomMinutesOpen + o.months[0].byBranch[B].roomMinutesOpen);
    expect(roomUsage(o.months[0].byBranch[A])).toBe(Math.round((20_000 * 1000) / 21600) / 10);
    expect(roomUsage(o.months[0].byBranch[A])!).toBeGreaterThan(90);
  });

  it("the setting scales the open minutes and room usage can exceed 100", () => {
    const small = buildTeachingOverview({ month: MONTH, currentMonth: "2026-12", months: [MONTH], branches: [branches[0]], teaching: flows([cell(MONTH, A, { rooms: 1, openDays: 7, roomMinutesUsed: 600 })], [], 5), parents: noParents });
    expect(small.months[0].total.roomMinutesOpen).toBe(300);
    expect(roomUsage(small.months[0].total)).toBe(200);
  });

  it("takes distinct portal accounts and consent for the combined total from the functions' combined rows, and the branch cell for one branch", () => {
    const parents: ParentFlows = {
      portal: { cells: [{ month: MONTH, branchId: A, accounts: 3, signIns: 5 }, { month: MONTH, branchId: B, accounts: 2, signIns: 4 }], combined: [{ month: MONTH, accounts: 4, signIns: 7 }] },
      consent: { cells: [{ month: MONTH, branchId: A, active: 10, consentRecorded: 8 }, { month: MONTH, branchId: B, active: 5, consentRecorded: 1 }], combined: [{ month: MONTH, active: 14, consentRecorded: 8 }] },
      zalo: null,
    };
    const both = buildTeachingOverview({ month: MONTH, currentMonth: "2026-12", months: [MONTH], branches, teaching: flows([]), parents });
    expect(both.months[0].total).toMatchObject({ portalAccounts: 4, portalSignIns: 7, active: 14, consentRecorded: 8 });
    expect(consentRate(both.months[0].total)).toBe(57.1);
    const one = buildTeachingOverview({ month: MONTH, currentMonth: "2026-12", months: [MONTH], branches: [branches[0]], teaching: flows([]), parents });
    expect(one.months[0].total).toMatchObject({ portalAccounts: 3, portalSignIns: 5, active: 10, consentRecorded: 8 });
  });

  it("keeps families linked to Zalo beside the months: combined distinct, one branch its own cell, null when not read (#514)", () => {
    const zalo = { month: "2026-12", cells: [{ branchId: A, active: 10, zaloLinked: 4 }, { branchId: B, active: 5, zaloLinked: 5 }], combined: { active: 14, zaloLinked: 8 } };
    const at = (bs: typeof branches, z: ParentFlows["zalo"]) => buildTeachingOverview({ month: MONTH, currentMonth: "2026-12", months: [MONTH], branches: bs, teaching: flows([]), parents: { ...noParents, zalo: z } });
    expect(at(branches, zalo).zalo).toEqual({ total: { active: 14, zaloLinked: 8 }, byBranch: { [A]: { active: 10, zaloLinked: 4 }, [B]: { active: 5, zaloLinked: 5 } } });
    expect(at([branches[1]], zalo).zalo?.total).toEqual({ active: 5, zaloLinked: 5 });
    expect(at(branches, null).zalo).toBeNull();
    expect(zaloLinkRate({ active: 520, zaloLinked: 412 })).toBe(79.2);
    expect(zaloLinkRate({ active: 0, zaloLinked: 0 })).toBeNull();
    expect(zaloLinkRate(null)).toBeNull();
    // A center with active students today is not empty, even when the chosen months hold nothing.
    expect(isEmptyTeaching(at(branches, zalo))).toBe(false);
  });

  it("leaves out branches that are not in the list and gives zeros for a month without cells", () => {
    const o = buildTeachingOverview({ month: MONTH, currentMonth: "2026-12", months: [MONTH, "2026-10"], branches: [branches[0]], teaching: flows([cell(MONTH, B, { sessions: 9 }), cell(MONTH, A, { sessions: 2 })]), parents: noParents });
    expect(o.months[0].total.sessions).toBe(2);
    expect(o.months[1].total).toEqual(zeroTeaching());
  });

  it("isEmptyTeaching is true only with nothing at all", () => {
    expect(isEmptyTeaching(buildTeachingOverview({ month: MONTH, currentMonth: MONTH, branches, teaching: flows([]), parents: noParents }))).toBe(true);
    expect(isEmptyTeaching(buildTeachingOverview({ month: MONTH, currentMonth: MONTH, branches, teaching: flows([cell("2026-03", A, { cancelledClosure: 1 })]), parents: noParents }))).toBe(false);
  });
});

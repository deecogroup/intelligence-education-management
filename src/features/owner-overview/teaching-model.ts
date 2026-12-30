// Owner business performance, teaching and parents section (issue #158, defaults rows 391-399): the overview model. Pure: turns the
// figures the owning slices already compute (teaching months of slice C, care months and portal sign-ins of slice B, consent coverage of
// slice A) into one set of integer counts per month, branch and combined. It never recomputes a rule. Rates are always worked out from
// the summed counts (never averaged across branches) and are null when the denominator is 0 (shown as a dash, never 0 %, no bar).
// Nothing here is money, pay or commission.
import type { CareMonths } from "@/features/attendance/care-months";
import type { TeachingMonths } from "@/features/classes/teaching-months";
import type { PortalSignInMonths } from "@/features/portal-home/sign-in-months";
import type { ConsentCoverageMonths, ZaloLinkCoverage } from "@/features/student-reports/service";
import { overviewMonths } from "./params";

export type TeachingFigures = {
  /** Sessions of the month that were not cancelled. */
  sessions: number;
  /** Regular places held on the sessions' days, and the classes' maximum, both summed over the sessions. */
  placeSum: number;
  capacitySum: number;
  roomMinutesUsed: number;
  roomMinutesOpen: number;
  marks: number;
  attended: number;
  reportDays: number;
  reportSameDay: number;
  cancelled: number;
  cancelledClosure: number;
  substituted: number;
  makeupOutstanding: number;
  makeupExpired: number;
  portalAccounts: number;
  portalSignIns: number;
  active: number;
  consentRecorded: number;
};

export const zeroTeaching = (): TeachingFigures => ({
  sessions: 0, placeSum: 0, capacitySum: 0, roomMinutesUsed: 0, roomMinutesOpen: 0, marks: 0, attended: 0, reportDays: 0, reportSameDay: 0,
  cancelled: 0, cancelledClosure: 0, substituted: 0, makeupOutstanding: 0, makeupExpired: 0, portalAccounts: 0, portalSignIns: 0, active: 0, consentRecorded: 0,
});

const round1 = (n: number) => Math.round(n * 10) / 10;
const rate = (num: number, den: number): number | null => (den > 0 ? round1((num * 100) / den) : null);

/** Places ÷ capacity over the month's sessions, percent with one decimal; null with no capacity (defaults row 391). */
export const fillRate = (f: TeachingFigures): number | null => rate(f.placeSum, f.capacitySum);
/** Room minutes used ÷ room minutes open, percent with one decimal; can pass 100; null when no room was open (row 392). */
export const roomUsage = (f: TeachingFigures): number | null => rate(f.roomMinutesUsed, f.roomMinutesOpen);
/** (present + late) ÷ marks, percent with one decimal; null with no mark (row 393). */
export const attendanceRate = (f: TeachingFigures): number | null => rate(f.attended, f.marks);
/** Sessions whose lesson report was first saved on their day ÷ sessions whose day is over, percent with one decimal; null when none is due (row 395). */
export const sameDayReportRate = (f: TeachingFigures): number | null => rate(f.reportSameDay, f.reportDays);
/** Active students with a consent recorded ÷ active students, percent with one decimal; null with no active student (row 398). */
export const consentRate = (f: TeachingFigures): number | null => rate(f.consentRecorded, f.active);

/** Active students of the running month, and how many of them have a parent linked to the center's Zalo account now (#514). */
export type ZaloFigures = { active: number; zaloLinked: number };
/** Linked ÷ active, percent with one decimal; null without the figure (flag off) or without an active student (row 486). */
export const zaloLinkRate = (f: ZaloFigures | null): number | null => (f ? rate(f.zaloLinked, f.active) : null);

/** Average students per session, one decimal; null with no session (table only). */
export const avgStudentsPerSession = (f: TeachingFigures): number | null => (f.sessions > 0 ? round1(f.placeSum / f.sessions) : null);

export type TeachingMonth = {
  month: string;
  /** The current local month: not finished, so every figure of it can still change. */
  provisional: boolean;
  total: TeachingFigures;
  byBranch: Record<string, TeachingFigures>;
};

export type OwnerTeachingOverview = {
  /** The chosen month (the last of `months`). */
  month: string;
  currentMonth: string;
  branches: { id: string; name: string }[];
  /** 13 months, oldest first: the 12-month trend plus the same month last year. */
  months: TeachingMonth[];
  /**
   * Families linked to Zalo, as of now whatever month is chosen (so beside `months`, never in them); null while
   * FEATURE_ZALO_LINKING is off. `total` is the combined figure, or the branch's own when one branch is covered.
   */
  zalo: { total: ZaloFigures; byBranch: Record<string, ZaloFigures> } | null;
};

export type TeachingFlows = { teaching: TeachingMonths; care: CareMonths; /** Setting `schedule.room_open_hours_per_week`. */ roomOpenHoursPerWeek: number };
export type ParentFlows = { portal: PortalSignInMonths; consent: ConsentCoverageMonths; /** null while FEATURE_ZALO_LINKING is off. */ zalo: ZaloLinkCoverage | null };

export function buildTeachingOverview(input: {
  month: string;
  currentMonth: string;
  /** The months to build, oldest first; default the 13 of the page. */
  months?: readonly string[];
  branches: { id: string; name: string }[];
  teaching: TeachingFlows;
  parents: ParentFlows;
}): OwnerTeachingOverview {
  const { branches, teaching, parents } = input;
  const ids = new Set(branches.map((b) => b.id));
  const only = branches.length === 1 ? branches[0].id : null;
  const hours = teaching.roomOpenHoursPerWeek;

  const figures = new Map<string, TeachingFigures>();
  const at = (month: string, branchId: string) => {
    const k = `${month}|${branchId}`;
    let f = figures.get(k);
    if (!f) figures.set(k, (f = zeroTeaching()));
    return f;
  };
  for (const c of teaching.teaching.cells) {
    if (!ids.has(c.branchId)) continue;
    const f = at(c.month, c.branchId);
    f.sessions = c.sessions;
    f.placeSum = c.placeSum;
    f.capacitySum = c.capacitySum;
    f.cancelled = c.cancelled;
    f.cancelledClosure = c.cancelledClosure;
    f.substituted = c.substituted;
    f.roomMinutesUsed = c.roomMinutesUsed;
    // Open minutes = rooms x open days x hours a week x 60 / 7 (a week has 7 days).
    f.roomMinutesOpen = Math.round((c.rooms * c.openDays * hours * 60) / 7);
  }
  for (const c of teaching.care.cells) {
    if (!ids.has(c.branchId)) continue;
    const f = at(c.month, c.branchId);
    f.marks = c.marks;
    f.attended = c.attended;
    f.reportDays = c.reportDays;
    f.reportSameDay = c.reportSameDay;
    f.makeupOutstanding = c.makeupOutstanding;
    f.makeupExpired = c.makeupExpired;
  }
  for (const c of parents.portal.cells) {
    if (!ids.has(c.branchId)) continue;
    const f = at(c.month, c.branchId);
    f.portalAccounts = c.accounts;
    f.portalSignIns = c.signIns;
  }
  for (const c of parents.consent.cells) {
    if (!ids.has(c.branchId)) continue;
    const f = at(c.month, c.branchId);
    f.active = c.active;
    f.consentRecorded = c.consentRecorded;
  }
  const portalCombined = new Map(parents.portal.combined.map((c) => [c.month, c]));
  const consentCombined = new Map(parents.consent.combined.map((c) => [c.month, c]));

  const months: TeachingMonth[] = (input.months ?? overviewMonths(input.month)).map((month) => {
    const byBranch: Record<string, TeachingFigures> = {};
    const total = zeroTeaching();
    for (const b of branches) {
      const f = at(month, b.id);
      byBranch[b.id] = f;
      for (const k of SUMMED) total[k] += f[k];
    }
    // Distinct across the branches (an account with children at two branches, a student at two branches, once): the functions' own combined rows.
    const portal = only ? undefined : portalCombined.get(month);
    const consent = only ? undefined : consentCombined.get(month);
    total.portalAccounts = only ? byBranch[only].portalAccounts : (portal?.accounts ?? 0);
    total.portalSignIns = only ? byBranch[only].portalSignIns : (portal?.signIns ?? 0);
    total.active = only ? byBranch[only].active : (consent?.active ?? 0);
    total.consentRecorded = only ? byBranch[only].consentRecorded : (consent?.consentRecorded ?? 0);
    return { month, provisional: month === input.currentMonth, total, byBranch };
  });
  return { month: input.month, currentMonth: input.currentMonth, branches, months, zalo: zaloOf(parents.zalo, branches) };
}

function zaloOf(coverage: ZaloLinkCoverage | null, branches: { id: string }[]): OwnerTeachingOverview["zalo"] {
  if (!coverage) return null;
  const byBranch: Record<string, ZaloFigures> = {};
  for (const b of branches) {
    const c = coverage.cells.find((x) => x.branchId === b.id);
    byBranch[b.id] = { active: c?.active ?? 0, zaloLinked: c?.zaloLinked ?? 0 };
  }
  // Distinct across the branches: the function's own combined figure.
  return { total: branches.length === 1 ? byBranch[branches[0].id] : coverage.combined, byBranch };
}

/** The figures that are plain sums of the branch cells (the others come from the functions' combined rows). */
const SUMMED = ["sessions", "placeSum", "capacitySum", "roomMinutesUsed", "roomMinutesOpen", "marks", "attended", "reportDays", "reportSameDay", "cancelled", "cancelledClosure", "substituted", "makeupOutstanding", "makeupExpired"] as const satisfies readonly (keyof TeachingFigures)[];

/** True when nothing at all happened in the 13 months (the empty state). */
export function isEmptyTeaching(o: OwnerTeachingOverview): boolean {
  return (o.zalo?.total.active ?? 0) === 0 && o.months.every((m) => m.total.sessions === 0 && m.total.cancelled === 0 && m.total.cancelledClosure === 0 && m.total.marks === 0 && m.total.makeupOutstanding === 0 && m.total.makeupExpired === 0 && m.total.portalSignIns === 0 && m.total.active === 0);
}

// Owner branch comparison (issue #160): the URL state. Pure. A plain GET form: `branch` and `month` as the other overview
// sections, but the default month is the last complete month (defaults row 383); `figure` (registry key, default earned
// revenue), `sort` (registry key, default the chosen figure) and `dir` (asc | desc, default the figure's best first).
// Anything unknown falls back silently.
import { DEFAULT_FIGURE, type FigureFlags } from "./compare-figures";
import { COMPARE_BY, figuresFor, type CompareBy } from "./compare-group-figures";
import { lastMonthOf, overviewPickerMonths, parseOverviewParams, type OverviewParams } from "./params";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The view when `by` is absent: someone with one branch cannot compare branches, so courses (defaults row 463). */
export const compareDefaultBy = (financeBranchCount: number): CompareBy => (financeBranchCount === 1 ? "course" : "branch");

export const COMPARE_PAGE = "/staff/overview/compare";
export type CompareDir = "asc" | "desc";

/** `sorted`: the URL asked for a table order (the folded table then stays open after a sort). */
/** `by`: what the rows are (issue #505): branches (default), courses or levels; the figures offered follow it. */
export type CompareParams = OverviewParams & { by: CompareBy; figure: string; sort: string; dir: CompareDir; sorted: boolean };

/** The direction that puts the best value first for a figure. */
export const bestFirstDir = (figureKey: string, by: CompareBy = "branch"): CompareDir => (figuresFor(by, { zaloLinking: true }).find((f) => f.key === figureKey)?.better === "lower" ? "asc" : "desc");

/**
 * `defaultBy`: the view when `by` is absent (courses for someone with one branch, who cannot compare branches, defaults row 463).
 * An unknown `by` falls back to it too. `figure` and `sort` are checked against the figures of the view, so a figure that exists
 * only per branch falls back to the default figure in the course and level views, and a figure behind a flag that is off too.
 */
export function parseCompareParams(raw: Raw, currentMonth: string, defaultBy: CompareBy = "branch", flags: FigureFlags = { zaloLinking: false }): CompareParams {
  const base = parseOverviewParams(raw, currentMonth);
  const wanted = (first(raw.month) ?? "").trim();
  const month = overviewPickerMonths(currentMonth).includes(wanted) ? wanted : lastMonthOf(currentMonth);
  const askedBy = (first(raw.by) ?? "").trim();
  const by = (COMPARE_BY as readonly string[]).includes(askedBy) ? (askedBy as CompareBy) : defaultBy;
  const known = figuresFor(by, flags);
  const figure = known.find((f) => f.key === (first(raw.figure) ?? "").trim())?.key ?? DEFAULT_FIGURE;
  const askedSort = known.find((f) => f.key === (first(raw.sort) ?? "").trim())?.key;
  const sort = askedSort ?? figure;
  const d = (first(raw.dir) ?? "").trim();
  const dir: CompareDir = d === "asc" || d === "desc" ? d : bestFirstDir(sort, by);
  return { branchId: base.branchId, branchProblem: base.branchProblem, month, by, figure, sort, dir, sorted: askedSort !== undefined };
}

/** `?branch=&month=&figure=&sort=&dir=`; empty values left out. */
export function compareQuery(p: { by?: CompareBy | null; defaultBy?: CompareBy; branchId?: string | null; month?: string | null; figure?: string | null; sort?: string | null; dir?: CompareDir | null }): string {
  const s = new URLSearchParams();
  if (p.by && p.by !== (p.defaultBy ?? "branch")) s.set("by", p.by);
  if (p.branchId) s.set("branch", p.branchId);
  if (p.month) s.set("month", p.month);
  if (p.figure) s.set("figure", p.figure);
  if (p.sort) s.set("sort", p.sort);
  if (p.dir) s.set("dir", p.dir);
  const out = s.toString();
  return out ? `?${out}` : "";
}

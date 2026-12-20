// Owner branch comparison (issue #160): the URL state. Pure. A plain GET form: `branch` and `month` as the other overview
// sections, but the default month is the last complete month (defaults row 383); `figure` (registry key, default earned
// revenue), `sort` (registry key, default the chosen figure) and `dir` (asc | desc, default the figure's best first).
// Anything unknown falls back silently.
import { DEFAULT_FIGURE, figureByKey } from "./compare-figures";
import { lastMonthOf, overviewPickerMonths, parseOverviewParams, type OverviewParams } from "./params";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export const COMPARE_PAGE = "/staff/overview/compare";
export type CompareDir = "asc" | "desc";

/** `sorted`: the URL asked for a table order (the folded table then stays open after a sort). */
export type CompareParams = OverviewParams & { figure: string; sort: string; dir: CompareDir; sorted: boolean };

/** The direction that puts the best value first for a figure. */
export const bestFirstDir = (figureKey: string): CompareDir => (figureByKey(figureKey)?.better === "lower" ? "asc" : "desc");

export function parseCompareParams(raw: Raw, currentMonth: string): CompareParams {
  const base = parseOverviewParams(raw, currentMonth);
  const wanted = (first(raw.month) ?? "").trim();
  const month = overviewPickerMonths(currentMonth).includes(wanted) ? wanted : lastMonthOf(currentMonth);
  const figure = figureByKey((first(raw.figure) ?? "").trim())?.key ?? DEFAULT_FIGURE;
  const askedSort = figureByKey((first(raw.sort) ?? "").trim())?.key;
  const sort = askedSort ?? figure;
  const d = (first(raw.dir) ?? "").trim();
  const dir: CompareDir = d === "asc" || d === "desc" ? d : bestFirstDir(sort);
  return { branchId: base.branchId, branchProblem: base.branchProblem, month, figure, sort, dir, sorted: askedSort !== undefined };
}

/** `?branch=&month=&figure=&sort=&dir=`; empty values left out. */
export function compareQuery(p: { branchId?: string | null; month?: string | null; figure?: string | null; sort?: string | null; dir?: CompareDir | null }): string {
  const s = new URLSearchParams();
  if (p.branchId) s.set("branch", p.branchId);
  if (p.month) s.set("month", p.month);
  if (p.figure) s.set("figure", p.figure);
  if (p.sort) s.set("sort", p.sort);
  if (p.dir) s.set("dir", p.dir);
  const out = s.toString();
  return out ? `?${out}` : "";
}

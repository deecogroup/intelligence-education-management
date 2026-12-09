// Pure helpers of the sales dashboard (issue #164): counting, merging and rates. No I/O.
import { LEAD_STAGES, type LeadStage } from "@/db/schema";
import type { DashboardKind, EnrolmentCounts, KindFigures, SourceConversion, StageCount } from "./types";

export const emptyKindFigures = (): KindFigures => ({ new: { enrolments: 0, revenueVnd: 0 }, renewal: { enrolments: 0, revenueVnd: 0 } });

/** Enrolments counted toward the target: both kinds, or new only (setting `sales.enrolment_target_counts`). */
export function countedEnrolments(byKind: Record<DashboardKind, { enrolments: number }>, mode: EnrolmentCounts): number {
  return mode === "new_only" ? byKind.new.enrolments : byKind.new.enrolments + byKind.renewal.enrolments;
}

/** Whole percent of leads that were enrolled (rounded); null when there are no leads. */
export function conversionPercent(enrolled: number, leads: number): number | null {
  return leads > 0 ? Math.round((enrolled * 100) / leads) : null;
}

/**
 * The stages to show, in pipeline order: every stage the center uses, and a stage it does not use only
 * when it holds leads (an older lead can still sit there).
 */
export function stageCounts(rows: readonly { stage: LeadStage; n: number }[], enabled: readonly LeadStage[]): StageCount[] {
  const by = new Map<LeadStage, number>();
  for (const r of rows) by.set(r.stage, (by.get(r.stage) ?? 0) + r.n);
  return LEAD_STAGES.flatMap((stage) => {
    const count = by.get(stage) ?? 0;
    const on = enabled.includes(stage);
    return on || count > 0 ? [{ stage, enabled: on, count }] : [];
  });
}

const sourceKey = (s: Pick<SourceConversion, "leadSourceId">) => s.leadSourceId ?? "none";

/** Adds up rows of the same source; biggest source first, then by name. */
export function mergeConversion(rows: readonly SourceConversion[]): SourceConversion[] {
  const by = new Map<string, SourceConversion>();
  for (const r of rows) {
    const k = sourceKey(r);
    const cur = by.get(k);
    if (cur) {
      cur.leads += r.leads;
      cur.enrolled += r.enrolled;
      cur.lost += r.lost;
    } else by.set(k, { ...r });
  }
  return [...by.values()].sort(
    (a, b) => b.leads - a.leads || (a.name ?? a.systemKey ?? "").localeCompare(b.name ?? b.systemKey ?? "", "vi") || sourceKey(a).localeCompare(sourceKey(b)),
  );
}

/** Open leads now: every stage that is not enrolled or lost. */
export const openLeads = (pipeline: readonly StageCount[]): number => pipeline.filter((s) => s.stage !== "enrolled" && s.stage !== "lost").reduce((a, s) => a + s.count, 0);

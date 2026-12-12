// Portal results (issue #174): pure row-to-view helpers shared by the service and unit-tested.
// Rows come from app_portal_student_assessments (migration 0116, architecture.md "Migrated: class
// test sheets and scores"). Scores arrive as numeric strings ("7.50"); they are shown with the
// Vietnamese decimal comma and no trailing zeros ("7,5") without floating point.
import { dayOf } from "@/features/portal-attendance/format";
import { formatDecimal } from "@/features/assessments/score";

export type ResultKind = "mid_course" | "end_of_course";
const KINDS = new Set<string>(["mid_course", "end_of_course"]);
/** An unknown kind reads as null (the view shows a generic "Bài kiểm tra"); a placement never arrives. */
export const resultKind = (v: string | null): ResultKind | null => (v && KINDS.has(v) ? (v as ResultKind) : null);

export type ResultRow = {
  assessment_id: string;
  kind: string;
  assessed_on: string | Date;
  class_id: string;
  class_code: string;
  /** Null when the class row is not visible (the reader uses a LEFT JOIN). */
  class_name: string | null;
  score: string | null;
  max_score: string | null;
  scale: string | null;
  level: string | null;
  teacher_comment: string | null;
};

export type PortalResult = {
  id: string;
  kind: ResultKind | null;
  /** `yyyy-mm-dd`, the center's calendar day. */
  date: string;
  /** Null when the class name is unknown: the view then shows no class line. */
  className: string | null;
  /** "7,5" or null when only a level or comment was entered. */
  score: string | null;
  /** "10" */
  maxScore: string | null;
  /** The free scale label, e.g. "Thang điểm 10". */
  scale: string | null;
  level: string | null;
  comment: string | null;
};

const text = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

const safeDecimal = (v: string | null): string | null => {
  if (v === null || v === undefined || v === "") return null;
  try {
    return formatDecimal(v);
  } catch {
    return null;
  }
};

export function toResult(r: ResultRow): PortalResult {
  return {
    id: r.assessment_id,
    kind: resultKind(r.kind),
    date: dayOf(r.assessed_on),
    className: text(r.class_name),
    score: safeDecimal(r.score),
    maxScore: safeDecimal(r.max_score),
    scale: text(r.scale),
    level: text(r.level),
    comment: text(r.teacher_comment),
  };
}

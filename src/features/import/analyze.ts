import "server-only";
import { analyzeTables } from "@/db";

/** Rows created by one commit from which planner statistics are refreshed (#534). */
export const ANALYZE_ROW_THRESHOLD = 3000;

/** Tables the import commits write to (students, families, enrolments, payments, syllabus lessons). */
export const IMPORT_ANALYZE_TABLES = [
  "student",
  "guardian",
  "student_guardian",
  "enrolment",
  "enrolment_price",
  "payment",
  "payment_schedule",
  "lead",
  "syllabus_lesson",
  "import_row",
] as const;

type Analyzer = (tables: readonly string[]) => Promise<string[]>;

/**
 * After a very large import commits, autovacuum has not yet analyzed the new rows and the planner
 * picks bad plans (app_earned_tuition_inputs_months took over 40 s). Run ANALYZE once the commit
 * transaction is over. Never throws and never affects the import: a failure is only logged
 * (table names, no data). Returns true when it ran.
 */
export async function analyzeAfterLargeImport(
  created: number,
  analyze: Analyzer = analyzeTables,
  threshold = ANALYZE_ROW_THRESHOLD,
): Promise<boolean> {
  if (created < threshold) return false;
  try {
    const failed = await analyze(IMPORT_ANALYZE_TABLES);
    if (failed.length > 0) console.warn("analyze after import failed for", failed.join(","));
  } catch (e) {
    console.warn("analyze after import failed", e instanceof Error ? e.name : "unknown");
  }
  return true;
}

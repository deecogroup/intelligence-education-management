import "server-only";
import { sql } from "drizzle-orm";
import { withTenant } from "@/db";
import type { StaffContext } from "@/lib/auth";

/**
 * Rows created by one commit from which planner statistics are refreshed (#534). Imports are per
 * branch and per kind, so a center's first files hold hundreds to a few thousand rows each; the
 * refresh reads a bounded sample per table so it is quick enough to run in the request.
 */
export const ANALYZE_ROW_THRESHOLD = 500;

/** ANALYZE of the tables an import writes; the app role may not run it directly (migration 0161). */
async function analyzeImportTables(ctx: StaffContext): Promise<void> {
  await withTenant(ctx, (tx) => tx.execute(sql`select app_analyze_import_tables()`));
}

/**
 * After a large import commits, autovacuum has not yet analyzed the new rows and the planner picks
 * bad plans (app_earned_tuition_inputs_months took over 40 s). Call it once the commit transaction
 * is over. Never throws and never affects the import: a failure is only logged (no data).
 * Returns true when it ran.
 */
export async function analyzeAfterLargeImport(
  ctx: StaffContext,
  created: number,
  analyze: (ctx: StaffContext) => Promise<void> = analyzeImportTables,
): Promise<boolean> {
  if (created < ANALYZE_ROW_THRESHOLD) return false;
  try {
    await analyze(ctx);
    return true;
  } catch (e) {
    console.warn("analyze after import failed; the import is saved", e instanceof Error ? e.name : "unknown");
    return false;
  }
}

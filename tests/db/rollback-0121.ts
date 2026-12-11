/**
 * Rolling back an older migration inside a test: 0121 (active-student usage counts, #182: the
 * table active_student_count, app_usage_recalculate_month and the usage.recalculated audit action)
 * (journal idx 96, after 0120_class_move, #144). 0122 (waiting list and class opening, #145;
 * tests/db/rollback-0122.ts) is newer, so ROLLBACK_0121 runs ROLLBACK_0122 first and REAPPLY_0121
 * (= UP_0121 + REAPPLY_0122) re-applies it last, as `pnpm db:rollback` would (newest first):
 * ROLLBACK_0120 (tests/db/rollback-0120.ts) runs ROLLBACK_0121 first and REAPPLY_0120
 * (= UP_0120 + REAPPLY_0121) re-applies it last, and every older chain goes through them, so 0122
 * is reached only through 0121. Its down script refuses while
 * usage.recalculated audit entries exist, so CLEAR_0121 removes them first (owner role, inside the
 * test's rolled-back transaction). The stored counts go with the table; re-applying leaves it
 * empty (the seed's rows come back only because the test's transaction is rolled back).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0122, ROLLBACK_0122 } from "./rollback-0122";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0121 = ["usage.recalculated"] as const;
export const CLEAR_0121 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0121.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0121 = readFileSync(path.join(DIR, "down", "0121_usage_counts.sql"), "utf8");
export const UP_0121 = readFileSync(path.join(DIR, "0121_usage_counts.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0122 (ROLLBACK_0122), then 0121's audit entries cleared and its down script. */
export const ROLLBACK_0121 = `${ROLLBACK_0122}\n${CLEAR_0121}\n${DOWN_0121}`;
/** Back after ROLLBACK_0121: 0121, then 0122 (the cleared entries stay gone; the test's transaction is rolled back). */
export const REAPPLY_0121 = `${UP_0121}\n${REAPPLY_0122}`;

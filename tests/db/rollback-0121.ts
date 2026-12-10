/**
 * Rolling back an older migration inside a test: 0121 (active-student usage counts, #182: the
 * table active_student_count, app_usage_recalculate_month and the usage.recalculated audit action)
 * is the newest migration (journal idx 95, after 0119_portal_payments, #132; 0120 is claimed by
 * another open PR and whichever merges second rechains), so every older chain rolls it back first,
 * as `pnpm db:rollback` would (newest first): ROLLBACK_0119 (tests/db/rollback-0119.ts) runs
 * ROLLBACK_0121 first and REAPPLY_0119 (= UP_0119 + REAPPLY_0121) re-applies it last, and every
 * older chain goes through them. Its down script refuses while usage.recalculated audit entries
 * exist, so CLEAR_0121 removes them first (owner role, inside the test's rolled-back transaction).
 * The stored counts go with the table; re-applying leaves it empty (the seed's rows come back only
 * because the test's transaction is rolled back).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0121 = ["usage.recalculated"] as const;
export const CLEAR_0121 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0121.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0121 = readFileSync(path.join(DIR, "down", "0121_usage_counts.sql"), "utf8");
export const UP_0121 = readFileSync(path.join(DIR, "0121_usage_counts.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0121 is the newest migration: its audit entries cleared, then its down script. */
export const ROLLBACK_0121 = `${CLEAR_0121}\n${DOWN_0121}`;
/** Back after ROLLBACK_0121 (the cleared entries stay gone; the test's transaction is rolled back). */
export const REAPPLY_0121 = UP_0121;

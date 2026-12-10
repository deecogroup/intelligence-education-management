/**
 * Rolling back an older migration inside a test: 0116 (class test sheets, #173: class_assessment,
 * the assessment link, the sheet and portal readers, the portal read policies on assessment and
 * the class_assessment.* audit actions; journal idx 91, after 0115_substitutes, #106). 0118 (staff
 * invitations, #77; tests/db/rollback-0118.ts) is newer, so ROLLBACK_0116 runs ROLLBACK_0118 first
 * and REAPPLY_0116 (= UP_0116 + REAPPLY_0118) re-applies it last. Every older chain rolls 0116 back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0115 (tests/db/rollback-0115.ts) runs ROLLBACK_0116 first and
 * REAPPLY_0115 (= UP_0115 + REAPPLY_0116) re-applies it last, and every older chain
 * (ROLLBACK_0114, ROLLBACK_0113, ...) goes through them. Its down script refuses while
 * class_assessment.* audit entries exist, so CLEAR_0116 removes them first (owner role, inside the
 * test's rolled-back transaction); the sheets are dropped by the down script itself (linked
 * results stay as unlinked class results).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0118, ROLLBACK_0118 } from "./rollback-0118";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0116 = [
  "class_assessment.created",
  "class_assessment.updated",
  "class_assessment.deleted",
  "class_assessment.results_saved",
] as const;
export const CLEAR_0116 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0116.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0116 = readFileSync(path.join(DIR, "down", "0116_class_assessments.sql"), "utf8");
export const UP_0116 = readFileSync(path.join(DIR, "0116_class_assessments.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0118 (ROLLBACK_0118), then 0116's audit entries cleared, then its down script. */
export const ROLLBACK_0116 = `${ROLLBACK_0118}\n${CLEAR_0116}\n${DOWN_0116}`;
/**
 * Back after ROLLBACK_0116: 0116, then 0118 (the cleared entries and the sheets stay gone; the
 * test's transaction is rolled back).
 */
export const REAPPLY_0116 = `${UP_0116}\n${REAPPLY_0118}`;

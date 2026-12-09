/**
 * Rolling back an older migration inside a test: 0071 (student_leaving and the students report
 * audit actions, #169) sets the audit action list (0070's plus student_report.*) and
 * app_audit_action_category, and adds a trigger on `student`, so it is rolled back first, as
 * `pnpm db:rollback` would (newest first). It is the newest migration (journal idx 63, after
 * 0070) and its down script restores 0070's list and function: ROLLBACK_0070
 * (tests/db/rollback-0070.ts) runs ROLLBACK_0071 first and REAPPLY_0070 re-applies UP_0071 after
 * UP_0070; ROLLBACK_0068 / REAPPLY_0068 use those, so every older chain (ROLLBACK_0067,
 * ROLLBACK_0064, ...) rolls it back
 * too. Its down script refuses while students report audit entries exist, so they are cleared
 * first (owner role, inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0071 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'student\\_report.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0071 = readFileSync(path.join(DIR, "down", "0071_student_leaving.sql"), "utf8");
export const UP_0071 = readFileSync(path.join(DIR, "0071_student_leaving.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Clear the entries and run 0071's down script. */
export const ROLLBACK_0071 = `${CLEAR_0071}\n${DOWN_0071}`;

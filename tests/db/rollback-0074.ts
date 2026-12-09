/**
 * Rolling back an older migration inside a test: 0074 (student_leaving and the students report
 * audit actions, #169) sets the audit action list (0072's plus student_report.*) and
 * app_audit_action_category, and adds a trigger on `student`, so it is rolled back first, as
 * `pnpm db:rollback` would (newest first). It is the newest migration (journal idx 65, after
 * 0073) and its down script restores 0072's list and function (0073 changes neither):
 * ROLLBACK_0073 (tests/db/rollback-0073.ts) runs ROLLBACK_0074 first and REAPPLY_0073 re-applies
 * UP_0074 after UP_0073; ROLLBACK_0072 / REAPPLY_0072 wrap those, and ROLLBACK_0070 / REAPPLY_0070 and ROLLBACK_0068 / REAPPLY_0068 use those, so every older
 * chain (ROLLBACK_0067, ROLLBACK_0064, ...) rolls it back too. Its down script refuses while
 * students report audit entries exist, so they are cleared first (owner role, inside the test's
 * rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0074 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'student\\_report.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0074 = readFileSync(path.join(DIR, "down", "0074_student_leaving.sql"), "utf8");
export const UP_0074 = readFileSync(path.join(DIR, "0074_student_leaving.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Clear the entries and run 0074's down script. */
export const ROLLBACK_0074 = `${CLEAR_0074}\n${DOWN_0074}`;

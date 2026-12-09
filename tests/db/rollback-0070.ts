/**
 * Rolling back a migration older than 0070 inside a test: 0070 (finance report exports get their
 * own audit action, #270) adds finance_report.exported to the audit action list and to
 * app_audit_action_category, so it is rolled back first, as `pnpm db:rollback` would (newest
 * first). Its down script refuses while finance_report.exported entries exist, so they are cleared
 * first (owner role, inside the test's rolled-back transaction). Journal idx 62, after 0068; 0071
 * (student_leaving and the students report audit actions, #169; tests/db/rollback-0071.ts, idx 63)
 * is newer and its down script restores 0070's list and function, so ROLLBACK_0070 runs
 * ROLLBACK_0071 first and REAPPLY_0070 re-applies UP_0071 after UP_0070. ROLLBACK_0068
 * (tests/db/rollback-0068.ts) runs ROLLBACK_0070 first and REAPPLY_0068 re-applies REAPPLY_0070
 * last; ROLLBACK_0067 / REAPPLY_0067 wrap those, so every older chain (ROLLBACK_0064,
 * ROLLBACK_0063, ROLLBACK_0061, DOWN_0060 / UP_0060, ROLLBACK_0059 and older) does too.
 * DOWN_0070 and UP_0070 are 0070's own files only.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0071, UP_0071 } from "./rollback-0071";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0070 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action = 'finance_report.exported';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0070 = readFileSync(path.join(DIR, "down", "0070_finance_report_audit.sql"), "utf8");
export const UP_0070 = readFileSync(path.join(DIR, "0070_finance_report_audit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0071 (students report entries cleared), then 0070 (entries cleared). */
export const ROLLBACK_0070 = `${ROLLBACK_0071}\n${CLEAR_0070}\n${DOWN_0070}`;
/** Back after ROLLBACK_0070: 0070, then 0071. */
export const REAPPLY_0070 = `${UP_0070}\n${UP_0071}`;

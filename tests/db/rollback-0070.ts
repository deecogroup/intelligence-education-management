/**
 * Rolling back a migration older than 0070 inside a test: 0070 (finance report exports get their
 * own audit action, #270) adds finance_report.exported to the audit action list and to
 * app_audit_action_category, so it is rolled back first, as `pnpm db:rollback` would (newest
 * first). Its down script refuses while finance_report.exported entries exist, so they are cleared
 * first (owner role, inside the test's rolled-back transaction). It is the newest migration
 * (journal idx 62, after 0068): ROLLBACK_0068 (tests/db/rollback-0068.ts) runs ROLLBACK_0070
 * first and REAPPLY_0068 re-applies UP_0070 last; ROLLBACK_0067 / REAPPLY_0067 wrap those, so
 * every older chain (ROLLBACK_0064, ROLLBACK_0063, ROLLBACK_0061, DOWN_0060 / UP_0060,
 * ROLLBACK_0059 and older) does too.
 * DOWN_0070 and UP_0070 are 0070's own files only.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0070 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action = 'finance_report.exported';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0070 = readFileSync(path.join(DIR, "down", "0070_finance_report_audit.sql"), "utf8");
export const UP_0070 = readFileSync(path.join(DIR, "0070_finance_report_audit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0070 (entries cleared). */
export const ROLLBACK_0070 = `${CLEAR_0070}\n${DOWN_0070}`;

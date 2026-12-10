/**
 * Rolling back an older migration inside a test: 0106 (teacher leave requests, #104: part-day
 * times on leave_request, the notification table, app_leave_request_sessions, the six-argument
 * app_leave_request_submit, the withdrawal triggers and the leave.requested / leave.withdrawn audit
 * actions) is the newest migration (journal idx 85, after 0105_teacher_availability, #103), so
 * every older chain rolls it back first, as `pnpm db:rollback` would (newest first):
 * ROLLBACK_0105 (tests/db/rollback-0105.ts) runs ROLLBACK_0106 first and REAPPLY_0105
 * (= UP_0105 + REAPPLY_0106) re-applies it last, and every older chain goes through them. Its
 * down script refuses while leave.* audit entries or part-day leave requests exist, so CLEAR_0106
 * removes them first (owner role, inside the test's rolled-back transaction); notifications go
 * with their table.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0106 = ["leave.requested", "leave.withdrawn"] as const;
export const CLEAR_0106 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0106.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE leave_request NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE leave_request_part NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM leave_request WHERE starts_time IS NOT NULL OR ends_time IS NOT NULL;`,
  `ALTER TABLE leave_request_part FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE leave_request FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0106 = readFileSync(path.join(DIR, "down", "0106_leave_requests.sql"), "utf8");
export const UP_0106 = readFileSync(path.join(DIR, "0106_leave_requests.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0106 is the newest migration: its audit entries and part-day requests cleared, then its down script. */
export const ROLLBACK_0106 = `${CLEAR_0106}\n${DOWN_0106}`;
/** Back after ROLLBACK_0106 (the cleared rows and the notifications stay gone; the test's transaction is rolled back). */
export const REAPPLY_0106 = UP_0106;

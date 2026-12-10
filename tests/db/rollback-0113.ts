/**
 * Rolling back an older migration inside a test: 0113 (leave decisions, #105: the leave.decided
 * audit action, the leave.approved / leave.declined notification kinds and their trigger, and the
 * readers app_leave_part_sessions and app_leave_needs_substitute; journal idx 88, after
 * 0112_staff_message, #178). 0116 (class test sheets, #173; tests/db/rollback-0116.ts) is newer,
 * so ROLLBACK_0113 runs ROLLBACK_0116 first and REAPPLY_0113 (= UP_0113 + REAPPLY_0116) re-applies
 * it last, as `pnpm db:rollback` would (newest first): ROLLBACK_0112 (tests/db/rollback-0112.ts) runs
 * ROLLBACK_0113 first and REAPPLY_0112 (= UP_0112 + REAPPLY_0113) re-applies it last, and every
 * older chain (ROLLBACK_0110, ROLLBACK_0106, ...) goes through them. Its down script refuses
 * while leave.decided audit entries exist, so CLEAR_0113 removes them first (owner role, inside
 * the test's rolled-back transaction); the decision notifications are deleted by the down script
 * itself.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0116, ROLLBACK_0116 } from "./rollback-0116";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0113 = ["leave.decided"] as const;
export const CLEAR_0113 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0113.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0113 = readFileSync(path.join(DIR, "down", "0113_leave_decisions.sql"), "utf8");
export const UP_0113 = readFileSync(path.join(DIR, "0113_leave_decisions.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0116 (ROLLBACK_0116), then 0113's audit entries cleared, then its down script. */
export const ROLLBACK_0113 = `${ROLLBACK_0116}\n${CLEAR_0113}\n${DOWN_0113}`;
/**
 * Back after ROLLBACK_0113: 0113, then 0116 (the cleared entries, notifications and sheets stay
 * gone; the test's transaction is rolled back).
 */
export const REAPPLY_0113 = `${UP_0113}\n${REAPPLY_0116}`;

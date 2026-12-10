/**
 * Rolling back an older migration inside a test: 0107 (leave decisions, #105: the leave.decided
 * audit action, the leave.approved / leave.declined notification kinds and their trigger, and the
 * readers app_leave_part_sessions and app_leave_needs_substitute) is the newest migration (journal
 * idx 86, after 0106_leave_requests, #104), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0106 (tests/db/rollback-0106.ts) runs
 * ROLLBACK_0107 first and REAPPLY_0106 (= UP_0106 + REAPPLY_0107) re-applies it last, and every
 * older chain goes through them. Its down script refuses while leave.decided audit entries exist,
 * so CLEAR_0107 removes them first (owner role, inside the test's rolled-back transaction); the
 * decision notifications are deleted by the down script itself.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0107 = ["leave.decided"] as const;
export const CLEAR_0107 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0107.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0107 = readFileSync(path.join(DIR, "down", "0107_leave_decisions.sql"), "utf8");
export const UP_0107 = readFileSync(path.join(DIR, "0107_leave_decisions.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0107 is the newest migration: its audit entries cleared, then its down script. */
export const ROLLBACK_0107 = `${CLEAR_0107}\n${DOWN_0107}`;
/** Back after ROLLBACK_0107 (the cleared entries and notifications stay gone; the test's transaction is rolled back). */
export const REAPPLY_0107 = UP_0107;

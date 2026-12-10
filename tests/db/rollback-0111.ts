/**
 * Rolling back an older migration inside a test: 0111 (leave decisions, #105: the leave.decided
 * audit action, the leave.approved / leave.declined notification kinds and their trigger, and the
 * readers app_leave_part_sessions and app_leave_needs_substitute) is the newest migration (journal
 * idx 87, after 0110_audit_log_viewed, #180), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0110 (tests/db/rollback-0110.ts) runs
 * ROLLBACK_0111 first and REAPPLY_0110 (= UP_0110 + REAPPLY_0111) re-applies it last, and every
 * older chain goes through them. Its down script refuses while leave.decided audit entries exist,
 * so CLEAR_0111 removes them first (owner role, inside the test's rolled-back transaction); the
 * decision notifications are deleted by the down script itself.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0111 = ["leave.decided"] as const;
export const CLEAR_0111 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0111.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0111 = readFileSync(path.join(DIR, "down", "0111_leave_decisions.sql"), "utf8");
export const UP_0111 = readFileSync(path.join(DIR, "0111_leave_decisions.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0111 is the newest migration: its audit entries cleared, then its down script. */
export const ROLLBACK_0111 = `${CLEAR_0111}\n${DOWN_0111}`;
/** Back after ROLLBACK_0111 (the cleared entries and notifications stay gone; the test's transaction is rolled back). */
export const REAPPLY_0111 = UP_0111;

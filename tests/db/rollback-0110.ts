/**
 * Rolling back an older migration inside a test: 0110 (the audit_log.viewed audit action, #180;
 * journal idx 86, after 0106_leave_requests; 0107-0109 are reserved numbers not yet in the
 * journal) is the newest migration, so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0106 (tests/db/rollback-0106.ts) runs
 * ROLLBACK_0110 first and REAPPLY_0106 (= UP_0106 + REAPPLY_0110) re-applies it last, and every
 * older chain goes through them. 0110 changes no table. Its down script restores 0106's audit
 * action list verbatim and refuses while audit_log.viewed entries exist, so CLEAR_0110 removes
 * them first (owner role, inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0110 = ["audit_log.viewed"] as const;
export const CLEAR_0110 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0110.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0110 = readFileSync(path.join(DIR, "down", "0110_audit_log_viewed.sql"), "utf8");
export const UP_0110 = readFileSync(path.join(DIR, "0110_audit_log_viewed.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0110 is the newest migration: its audit entries cleared, then its down script. */
export const ROLLBACK_0110 = `${CLEAR_0110}\n${DOWN_0110}`;
/** Back after ROLLBACK_0110 (the cleared entries stay gone; the test's transaction is rolled back). */
export const REAPPLY_0110 = UP_0110;

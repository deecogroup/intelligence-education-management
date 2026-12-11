/**
 * Rolling back an older migration inside a test: 0110 (the audit_log.viewed audit action, #180;
 * journal idx 86, after 0106_leave_requests; 0107-0109 and 0111 are unused numbers). 0112
 * (staff_message, #178; tests/db/rollback-0112.ts) and 0113 (leave decisions, #105;
 * tests/db/rollback-0113.ts) and 0114 (password reset, #179) are newer, so ROLLBACK_0110 runs
 * ROLLBACK_0112 (which runs ROLLBACK_0113, which runs ROLLBACK_0114, first) and REAPPLY_0110 (= UP_0110 + REAPPLY_0112) re-applies them last, as
 * `pnpm db:rollback` would (newest first). ROLLBACK_0106 (tests/db/rollback-0106.ts) runs
 * ROLLBACK_0110 first and REAPPLY_0106 (= UP_0106 + REAPPLY_0110) re-applies it last, and every
 * older chain goes through them. 0110 changes no table. Its down script restores 0106's audit
 * action list verbatim and refuses while audit_log.viewed entries exist, so CLEAR_0110 removes
 * them first (owner role, inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0112, ROLLBACK_0112 } from "./rollback-0112";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0110 = ["audit_log.viewed"] as const;
export const CLEAR_0110 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0110.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0110 = readFileSync(path.join(DIR, "down", "0110_audit_log_viewed.sql"), "utf8");
export const UP_0110 = readFileSync(path.join(DIR, "0110_audit_log_viewed.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0114, 0113 and 0112 (ROLLBACK_0112), then 0110's audit entries cleared, then its down script. */
export const ROLLBACK_0110 = `${ROLLBACK_0112}\n${CLEAR_0110}\n${DOWN_0110}`;
/** Back after ROLLBACK_0110: 0110, then 0112, 0113 and 0114 (the cleared entries stay gone; the test's transaction is rolled back). */
export const REAPPLY_0110 = `${UP_0110}\n${REAPPLY_0112}`;

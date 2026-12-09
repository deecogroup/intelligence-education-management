/**
 * Rolling back an older migration inside a test: 0088 (message log, #131) re-states the audit
 * action list (0082's plus message.viewed and message.retried), replaces 0045's message_guard and
 * 0030's message_update, adds the retry and masked-phone columns of `message` and changes the log
 * indexes. It is the newest migration (journal idx 72, after 0085_portal_attendance), so it is
 * rolled back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0085
 * (tests/db/rollback-0085.ts) runs ROLLBACK_0088 first and REAPPLY_0085 (= UP_0085 + UP_0088)
 * re-applies it; ROLLBACK_0084 / REAPPLY_0084 and every older chain use those. A test that runs an
 * older down script on its own that restores message_guard, message_update or the audit action
 * list (0030, 0033, 0037, 0045, 0082 and older audit lists) runs ROLLBACK_0088 before it and
 * UP_0088 after its up. Its down script refuses while message.viewed / message.retried entries or
 * retried messages exist, so CLEAR_0088 removes them first (owner role, inside the test's
 * rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0088 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN ('message.viewed', 'message.retried');`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE message NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM message WHERE retried_at IS NOT NULL;`,
  `ALTER TABLE message FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0088 = readFileSync(path.join(DIR, "down", "0088_message_log.sql"), "utf8");
export const UP_0088 = readFileSync(path.join(DIR, "0088_message_log.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0088 is the newest migration: its entries and retried messages cleared, then its down script. */
export const ROLLBACK_0088 = `${CLEAR_0088}\n${DOWN_0088}`;

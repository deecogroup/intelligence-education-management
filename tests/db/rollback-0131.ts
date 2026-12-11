/**
 * Rolling back an older migration inside a test: 0131 (schedule change messages, #139: the tables
 * schedule_notice and schedule_notice_change, the related type schedule_notice, the notice job's
 * and worker's functions and the portal marks) is the newest migration (journal idx 102, after
 * 0130_staff_users_followups, #370), so every older chain rolls it back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0130 (tests/db/rollback-0130.ts) runs ROLLBACK_0131 first and
 * REAPPLY_0130 (= UP_0130 + REAPPLY_0131) re-applies it last, and every older chain goes through
 * them (ROLLBACK_0129 reaches 0131 only through 0130). Its down script refuses while a message about a schedule_notice
 * exists, so CLEAR_0131 removes them first (owner role, inside the test's rolled-back
 * transaction). No audit actions. The notices go with their tables; re-applying leaves them empty.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0131 = [
  `ALTER TABLE message NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM message WHERE related_type = 'schedule_notice';`,
  `ALTER TABLE message FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0131 = readFileSync(path.join(DIR, "down", "0131_schedule_notices.sql"), "utf8");
export const UP_0131 = readFileSync(path.join(DIR, "0131_schedule_notices.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0131 is the newest migration: its messages cleared, then its down script. */
export const ROLLBACK_0131 = `${CLEAR_0131}\n${DOWN_0131}`;
/** Back after ROLLBACK_0131 (the cleared messages stay gone; the test's transaction is rolled back). */
export const REAPPLY_0131 = UP_0131;

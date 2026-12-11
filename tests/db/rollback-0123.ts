/**
 * Rolling back an older migration inside a test: 0123 (schedule change messages, #139: the tables
 * schedule_notice and schedule_notice_change, the related type schedule_notice, the notice job's
 * and worker's functions and the portal marks) is the newest migration on this branch (journal idx
 * 98, after 0122_waiting_list_opening, #145), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0122 (tests/db/rollback-0122.ts) runs
 * ROLLBACK_0123 first and REAPPLY_0122 (= UP_0122 + REAPPLY_0123) re-applies it last, and every
 * older chain goes through them. Its down script refuses while a message about a schedule_notice
 * exists, so CLEAR_0123 removes them first (owner role, inside the test's rolled-back
 * transaction). No audit actions. The notices go with their tables; re-applying leaves them empty.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0123 = [
  `ALTER TABLE message NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM message WHERE related_type = 'schedule_notice';`,
  `ALTER TABLE message FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0123 = readFileSync(path.join(DIR, "down", "0123_schedule_notices.sql"), "utf8");
export const UP_0123 = readFileSync(path.join(DIR, "0123_schedule_notices.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0123 is the newest migration: its messages cleared, then its down script. */
export const ROLLBACK_0123 = `${CLEAR_0123}\n${DOWN_0123}`;
/** Back after ROLLBACK_0123 (the cleared messages stay gone; the test's transaction is rolled back). */
export const REAPPLY_0123 = UP_0123;

/**
 * Rolling back an older migration inside a test: 0126 (schedule change messages, #139: the tables
 * schedule_notice and schedule_notice_change, the related type schedule_notice, the notice job's
 * and worker's functions and the portal marks) is the newest migration (journal idx 100, after
 * 0125_next_level_proposal, #146), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0125 (tests/db/rollback-0125.ts) runs
 * ROLLBACK_0126 first and REAPPLY_0125 (= UP_0125 + REAPPLY_0126) re-applies it last, and every
 * older chain goes through them (ROLLBACK_0124 reaches 0126 only through 0125). Its down script refuses while a message about a schedule_notice
 * exists, so CLEAR_0126 removes them first (owner role, inside the test's rolled-back
 * transaction). No audit actions. The notices go with their tables; re-applying leaves them empty.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0126 = [
  `ALTER TABLE message NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM message WHERE related_type = 'schedule_notice';`,
  `ALTER TABLE message FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0126 = readFileSync(path.join(DIR, "down", "0126_schedule_notices.sql"), "utf8");
export const UP_0126 = readFileSync(path.join(DIR, "0126_schedule_notices.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0126 is the newest migration: its messages cleared, then its down script. */
export const ROLLBACK_0126 = `${CLEAR_0126}\n${DOWN_0126}`;
/** Back after ROLLBACK_0126 (the cleared messages stay gone; the test's transaction is rolled back). */
export const REAPPLY_0126 = UP_0126;

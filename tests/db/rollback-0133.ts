/**
 * Rolling back an older migration inside a test: 0133 (schedule change messages, #139: the tables
 * schedule_notice and schedule_notice_change, the related type schedule_notice, the notice job's
 * and worker's functions and the portal marks) is journal idx 103, after 0132_makeup_scheduling
 * (#126). 0135 (class change message, #378; tests/db/rollback-0135.ts, idx 104) is newer and
 * replaces 0133's message functions, so ROLLBACK_0133 runs ROLLBACK_0135 first and REAPPLY_0133
 * (= UP_0133 + REAPPLY_0135) re-applies it last. Every older chain rolls 0133 back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0132 (tests/db/rollback-0132.ts) runs ROLLBACK_0133 first and
 * REAPPLY_0132 (= UP_0132 + REAPPLY_0133) re-applies it last, and every older chain goes through
 * them (ROLLBACK_0130 and older reach 0133 only through 0132). Its down script refuses while a message about a schedule_notice
 * exists, so CLEAR_0133 removes them first (owner role, inside the test's rolled-back
 * transaction). No audit actions. The notices go with their tables; re-applying leaves them empty.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0135, ROLLBACK_0135 } from "./rollback-0135";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0133 = [
  `ALTER TABLE message NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM message WHERE related_type = 'schedule_notice';`,
  `ALTER TABLE message FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0133 = readFileSync(path.join(DIR, "down", "0133_schedule_notices.sql"), "utf8");
export const UP_0133 = readFileSync(path.join(DIR, "0133_schedule_notices.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0135 (ROLLBACK_0135), then 0133's messages cleared, then its down script. */
export const ROLLBACK_0133 = `${ROLLBACK_0135}\n${CLEAR_0133}\n${DOWN_0133}`;
/** Back after ROLLBACK_0133: 0133, then 0135 (the cleared messages stay gone; the test's transaction is rolled back). */
export const REAPPLY_0133 = `${UP_0133}\n${REAPPLY_0135}`;

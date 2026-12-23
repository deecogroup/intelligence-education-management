/**
 * Rolling back an older migration inside a test: 0164 (closure of a cancelled session, #369:
 * schedule_change.holiday_id and its guard) is the newest migration (journal idx 130, after
 * 0163_schedule_notice_room_teacher, #399), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0163 (tests/db/rollback-0163.ts) runs
 * ROLLBACK_0164 first and REAPPLY_0163 (= UP_0163 + REAPPLY_0164) re-applies it last. Nothing to
 * clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0164 = readFileSync(path.join(DIR, "down", "0164_cancel_closure_link.sql"), "utf8");
export const UP_0164 = readFileSync(path.join(DIR, "0164_cancel_closure_link.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0164 is the newest migration: its down script. */
export const ROLLBACK_0164 = DOWN_0164;
/** Back after ROLLBACK_0164. */
export const REAPPLY_0164 = UP_0164;

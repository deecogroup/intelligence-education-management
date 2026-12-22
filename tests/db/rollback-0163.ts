/**
 * Rolling back an older migration inside a test: 0163 (schedule notices compare room and teacher,
 * #399: schedule_change.seq and two function bodies) is the newest migration (journal idx 129, after
 * 0162_message_channel_credential, #81), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0162 (tests/db/rollback-0162.ts) runs
 * ROLLBACK_0163 first and REAPPLY_0162 (= UP_0162 + REAPPLY_0163) re-applies it last. Nothing to
 * clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0163 = readFileSync(path.join(DIR, "down", "0163_schedule_notice_room_teacher.sql"), "utf8");
export const UP_0163 = readFileSync(path.join(DIR, "0163_schedule_notice_room_teacher.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0163 is the newest migration: its down script. */
export const ROLLBACK_0163 = DOWN_0163;
/** Back after ROLLBACK_0163. */
export const REAPPLY_0163 = UP_0163;

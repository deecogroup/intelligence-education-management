/**
 * Rolling back an older migration inside a test: 0163 (schedule notices compare room and teacher,
 * #399: schedule_change.seq and two function bodies) is journal idx 129, after
 * 0162_message_channel_credential (#81). 0164 (closure of a cancelled session, #369;
 * tests/db/rollback-0164.ts, idx 130) is newer, so ROLLBACK_0163 runs ROLLBACK_0164 first and
 * REAPPLY_0163 (= UP_0163 + REAPPLY_0164) re-applies it last. Every older chain reaches both, newest
 * first: ROLLBACK_0162 (tests/db/rollback-0162.ts) runs
 * ROLLBACK_0163 first and REAPPLY_0162 (= UP_0162 + REAPPLY_0163) re-applies it last. Nothing to
 * clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0164, ROLLBACK_0164 } from "./rollback-0164";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0163 = readFileSync(path.join(DIR, "down", "0163_schedule_notice_room_teacher.sql"), "utf8");
export const UP_0163 = readFileSync(path.join(DIR, "0163_schedule_notice_room_teacher.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0164 is newer: ROLLBACK_0164 first, then 0163's down script. */
export const ROLLBACK_0163 = `${ROLLBACK_0164}\n${DOWN_0163}`;
/** Back after ROLLBACK_0163: 0163, then 0164. */
export const REAPPLY_0163 = `${UP_0163}\n${REAPPLY_0164}`;

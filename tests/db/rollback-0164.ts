/**
 * Rolling back an older migration inside a test: 0164 (closure of a cancelled session, #369:
 * schedule_change.holiday_id and its guard) is journal idx 130, after
 * 0163_schedule_notice_room_teacher (#399). 0166 (class change notices, #399;
 * tests/db/rollback-0166.ts, idx 131) is newer: ROLLBACK_0164 runs ROLLBACK_0166 first and
 * REAPPLY_0164 (= UP_0164 + REAPPLY_0166) re-applies it last. Every older chain reaches both, newest
 * first: ROLLBACK_0163 (tests/db/rollback-0163.ts) runs
 * ROLLBACK_0164 first and REAPPLY_0163 (= UP_0163 + REAPPLY_0164) re-applies it last. Nothing to
 * clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0166, ROLLBACK_0166 } from "./rollback-0166";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0164 = readFileSync(path.join(DIR, "down", "0164_cancel_closure_link.sql"), "utf8");
export const UP_0164 = readFileSync(path.join(DIR, "0164_cancel_closure_link.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0166 is newer: ROLLBACK_0166 first, then 0164's down script. */
export const ROLLBACK_0164 = `${ROLLBACK_0166}\n${DOWN_0164}`;
/** Back after ROLLBACK_0164: 0164, then 0166. */
export const REAPPLY_0164 = `${UP_0164}\n${REAPPLY_0166}`;

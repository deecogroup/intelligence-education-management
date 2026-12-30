/**
 * Rolling back an older migration inside a test: 0183 (weekly owner summary, #162) is journal idx 148,
 * after 0182_promotion_conditions_jit_off. 0185 (tests/db/rollback-0185.ts) is newer: ROLLBACK_0183 runs
 * ROLLBACK_0185 first and REAPPLY_0183 re-applies it last. ROLLBACK_0182 (tests/db/rollback-0182.ts) runs ROLLBACK_0183 first and
 * REAPPLY_0182 (= UP_0182 + REAPPLY_0183) re-applies it last. Never refuses.
 * Deferred constraint checks run first: the down script alters staff_message.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0185, ROLLBACK_0185 } from "./rollback-0185";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0183 = readFileSync(path.join(DIR, "down", "0183_owner_weekly_summary.sql"), "utf8");
export const UP_0183 = readFileSync(path.join(DIR, "0183_owner_weekly_summary.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0185 is newer: ROLLBACK_0185 first, then 0183's down script. */
export const ROLLBACK_0183 = `${ROLLBACK_0185}\n${DOWN_0183}`;
/** Back after ROLLBACK_0183: 0183, then 0185. */
export const REAPPLY_0183 = `${UP_0183}\n${REAPPLY_0185}`;

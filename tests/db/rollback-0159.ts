/**
 * Rolling back an older migration inside a test: 0159 (merged records as targets, #493:
 * app_refuse_merged_record() with its lock, as SECURITY DEFINER, and the refusal on every table that
 * names a student or a parent) is journal idx 125, after 0158_discount_request_followups (#487-#489).
 * 0160 (earned months, #501; tests/db/rollback-0160.ts, idx 126) is newer, so ROLLBACK_0159 runs
 * ROLLBACK_0160 first and REAPPLY_0159 (= UP_0159 + REAPPLY_0160) re-applies it last. Every older
 * chain rolls 0159 back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0158 (tests/db/rollback-0158.ts) runs ROLLBACK_0159
 * first and REAPPLY_0158 (= UP_0158 + REAPPLY_0159) re-applies it last, so 0159 is reached only through
 * 0158 (and every older chain only through 0158's). Function and triggers only: nothing to clear, and
 * its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0160, ROLLBACK_0160 } from "./rollback-0160";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0159 = readFileSync(path.join(DIR, "down", "0159_merged_record_targets.sql"), "utf8");
export const UP_0159 = readFileSync(path.join(DIR, "0159_merged_record_targets.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0160 is newer: ROLLBACK_0160 first, then 0159's down script (no rows to clear). */
export const ROLLBACK_0159 = `${ROLLBACK_0160}\n${DOWN_0159}`;
/** Back after ROLLBACK_0159: 0159, then 0160. */
export const REAPPLY_0159 = `${UP_0159}\n${REAPPLY_0160}`;

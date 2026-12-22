/**
 * Rolling back an older migration inside a test: 0160 (earned months read each class session once,
 * #501: app_earned_tuition_inputs_months) is journal idx 126, after 0159_merged_record_targets (#493).
 * 0161 (import statistics, #534; tests/db/rollback-0161.ts, idx 127) is newer, so ROLLBACK_0160 runs
 * ROLLBACK_0161 first and REAPPLY_0160 (= UP_0160 + REAPPLY_0161) re-applies it last. Every older
 * chain rolls 0160 back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0159
 * (tests/db/rollback-0159.ts) runs ROLLBACK_0160 first and REAPPLY_0159 (= UP_0159 + REAPPLY_0160)
 * re-applies it last, so 0160 is reached only through 0159 (and every older chain only through
 * 0159's). Function body only: nothing to clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0161, ROLLBACK_0161 } from "./rollback-0161";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0160 = readFileSync(path.join(DIR, "down", "0160_earned_months_sessions_once.sql"), "utf8");
export const UP_0160 = readFileSync(path.join(DIR, "0160_earned_months_sessions_once.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0161 is newer: ROLLBACK_0161 first, then 0160's down script (no rows to clear). */
export const ROLLBACK_0160 = `${ROLLBACK_0161}\n${DOWN_0160}`;
/** Back after ROLLBACK_0160: 0160, then 0161. */
export const REAPPLY_0160 = `${UP_0160}\n${REAPPLY_0161}`;

/**
 * Rolling back an older migration inside a test: 0160 (earned months read each class session once,
 * #501: app_earned_tuition_inputs_months) is the newest migration (journal idx 126, after
 * 0159_merged_record_targets, #493), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0159
 * (tests/db/rollback-0159.ts) runs ROLLBACK_0160 first and REAPPLY_0159 (= UP_0159 + REAPPLY_0160)
 * re-applies it last, so 0160 is reached only through 0159 (and every older chain only through
 * 0159's). Function body only: nothing to clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0160 = readFileSync(path.join(DIR, "down", "0160_earned_months_sessions_once.sql"), "utf8");
export const UP_0160 = readFileSync(path.join(DIR, "0160_earned_months_sessions_once.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0160 is the newest migration: its down script. */
export const ROLLBACK_0160 = DOWN_0160;
/** Back after ROLLBACK_0160. */
export const REAPPLY_0160 = UP_0160;

/**
 * Rolling back an older migration inside a test: 0160 (earned months read each class session once,
 * #501: app_earned_tuition_inputs_months) is the newest migration (journal idx 125, after
 * 0158_discount_request_followups, #487-#489; 0159 is held by other open work, #493), so every
 * older chain rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0158
 * (tests/db/rollback-0158.ts) runs ROLLBACK_0160 first and REAPPLY_0158 (= UP_0158 + REAPPLY_0160)
 * re-applies it last, so 0160 is reached only through 0158 (and every older chain only through
 * 0158's). Function body only: nothing to clear, and its down script never refuses.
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

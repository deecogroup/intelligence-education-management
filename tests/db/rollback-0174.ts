/**
 * Rolling back an older migration inside a test: 0174 (trial confirmation per booking, #313) is journal
 * idx 139, after 0173_sibling_transfer_paused_renewal. 0175 (#177; tests/db/rollback-0175.ts) is newer:
 * ROLLBACK_0174 runs ROLLBACK_0175 first and REAPPLY_0174 re-applies it last. Every older chain rolls 0174
 * back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0173 (tests/db/rollback-0173.ts) runs
 * ROLLBACK_0174 first and REAPPLY_0173 (= UP_0173 + REAPPLY_0174) re-applies it last. Nothing to clear: it
 * replaces one function and one policy check, adds one function and never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0175, ROLLBACK_0175 } from "./rollback-0175";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0174 = readFileSync(path.join(DIR, "down", "0174_trial_confirmation_per_booking.sql"), "utf8");
export const UP_0174 = readFileSync(path.join(DIR, "0174_trial_confirmation_per_booking.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0175 is newer: ROLLBACK_0175 first, then 0174's down script. */
export const ROLLBACK_0174 = `${ROLLBACK_0175}\n${DOWN_0174}`;
/** Back after ROLLBACK_0174: 0174, then 0175. */
export const REAPPLY_0174 = `${UP_0174}\n${REAPPLY_0175}`;

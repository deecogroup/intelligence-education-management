/**
 * Rolling back an older migration inside a test: 0174 (trial confirmation per booking, #313) is the newest
 * migration (journal idx 139, after 0173_sibling_transfer_paused_renewal), so every older chain rolls it
 * back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0173 (tests/db/rollback-0173.ts) runs
 * ROLLBACK_0174 first and REAPPLY_0173 (= UP_0173 + REAPPLY_0174) re-applies it last. Nothing to clear: it
 * replaces one function and one policy check, adds one function and never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0174 = readFileSync(path.join(DIR, "down", "0174_trial_confirmation_per_booking.sql"), "utf8");
export const UP_0174 = readFileSync(path.join(DIR, "0174_trial_confirmation_per_booking.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0174 is the newest migration: its down script alone. */
export const ROLLBACK_0174 = DOWN_0174;
/** Back after ROLLBACK_0174. */
export const REAPPLY_0174 = UP_0174;

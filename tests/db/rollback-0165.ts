/**
 * Rolling back an older migration inside a test: 0165 (enrolment.status is written by database
 * functions only, #429) is the newest migration (journal idx 131, after 0164_cancel_closure_link,
 * #369), so every older chain rolls it back first, as `pnpm db:rollback` would (newest first):
 * ROLLBACK_0164 (tests/db/rollback-0164.ts) runs ROLLBACK_0165 first and REAPPLY_0164 (= UP_0164 +
 * REAPPLY_0165) re-applies it last. Nothing to clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0165 = readFileSync(path.join(DIR, "down", "0165_enrolment_status_writes.sql"), "utf8");
export const UP_0165 = readFileSync(path.join(DIR, "0165_enrolment_status_writes.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0165 is the newest migration: its down script. */
export const ROLLBACK_0165 = DOWN_0165;
/** Back after ROLLBACK_0165. */
export const REAPPLY_0165 = UP_0165;

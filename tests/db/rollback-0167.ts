/**
 * Rolling back an older migration inside a test: 0167 (enrolment.end_date is written by database
 * functions only, #570) is the newest migration (after 0165_enrolment_status_writes, #429), so every
 * older chain rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0165
 * (tests/db/rollback-0165.ts) runs ROLLBACK_0167 first and REAPPLY_0165 (= UP_0165 + REAPPLY_0167)
 * re-applies it last. Nothing to clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0167 = readFileSync(path.join(DIR, "down", "0167_enrolment_end_date_writes.sql"), "utf8");
export const UP_0167 = readFileSync(path.join(DIR, "0167_enrolment_end_date_writes.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0167 is the newest migration: its down script. */
export const ROLLBACK_0167 = DOWN_0167;
/** Back after ROLLBACK_0167. */
export const REAPPLY_0167 = UP_0167;

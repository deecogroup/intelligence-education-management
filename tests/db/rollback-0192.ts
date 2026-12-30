/**
 * Rolling back an older migration inside a test: 0192 (clean-up of Zalo link codes, #137) is the newest migration
 * (journal idx 155, after 0190_correction_day_counts), so every older chain rolls it back first: ROLLBACK_0190
 * (tests/db/rollback-0190.ts) runs ROLLBACK_0192 first and REAPPLY_0190 re-applies it last.
 * Deferred constraint checks run first: the down scripts alter tables with pending checks. Nothing to clear: the seed
 * writes no audit entry with the new action.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0192 = readFileSync(path.join(DIR, "down", "0192_zalo_link_code_cleanup.sql"), "utf8");
export const UP_0192 = readFileSync(path.join(DIR, "0192_zalo_link_code_cleanup.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0192 is the newest migration: its down script alone. */
export const ROLLBACK_0192 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0192}`;
/** Back after ROLLBACK_0192. */
export const REAPPLY_0192 = UP_0192;

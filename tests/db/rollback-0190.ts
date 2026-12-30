/**
 * Rolling back an older migration inside a test: 0190 (a corrected mark counts from the correction, #653) is the
 * newest migration (journal idx 154, after 0188_absence_conversations), so every older chain rolls it back first:
 * ROLLBACK_0188 (tests/db/rollback-0188.ts) runs ROLLBACK_0190 first and REAPPLY_0188 re-applies it last.
 * Deferred constraint checks run first: the down script alters attendance. Nothing to clear, never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0190 = readFileSync(path.join(DIR, "down", "0190_correction_day_counts.sql"), "utf8");
export const UP_0190 = readFileSync(path.join(DIR, "0190_correction_day_counts.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0190 is the newest migration: its down script alone. */
export const ROLLBACK_0190 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0190}`;
/** Back after ROLLBACK_0190. */
export const REAPPLY_0190 = UP_0190;

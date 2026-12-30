/**
 * Rolling back an older migration inside a test: 0189 (clean-up of Zalo link codes, #137) is the newest migration
 * (journal idx 154, after 0188_absence_conversations), so every older chain rolls it back first: ROLLBACK_0188
 * (tests/db/rollback-0188.ts) runs ROLLBACK_0189 first and REAPPLY_0188 re-applies it last.
 * Deferred constraint checks run first: the down scripts alter tables with pending checks. Nothing to clear: the seed
 * writes no audit entry with the new action.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0189 = readFileSync(path.join(DIR, "down", "0189_zalo_link_code_cleanup.sql"), "utf8");
export const UP_0189 = readFileSync(path.join(DIR, "0189_zalo_link_code_cleanup.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0189 is the newest migration: its down script alone. */
export const ROLLBACK_0189 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0189}`;
/** Back after ROLLBACK_0189. */
export const REAPPLY_0189 = UP_0189;

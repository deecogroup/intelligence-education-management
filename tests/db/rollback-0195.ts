/**
 * Rolling back an older migration inside a test: 0195 (lesson notes written with AI help, #699) is the newest migration
 * (journal idx 159, after 0194_support_access), so every older chain rolls it back first: ROLLBACK_0194
 * (tests/db/rollback-0194.ts) runs ROLLBACK_0195 first and REAPPLY_0194 re-applies it last.
 * Deferred constraint checks run first: the down script alters lesson_report.
 * Nothing to clear: the seed has no marked note, and tests that mark one roll back.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0195 = readFileSync(path.join(DIR, "down", "0195_lesson_report_ai_assisted.sql"), "utf8");
export const UP_0195 = readFileSync(path.join(DIR, "0195_lesson_report_ai_assisted.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0195 is the newest migration: its down script alone. */
export const ROLLBACK_0195 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0195}`;
/** Back after ROLLBACK_0195. */
export const REAPPLY_0195 = UP_0195;

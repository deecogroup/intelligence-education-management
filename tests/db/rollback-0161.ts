/**
 * Rolling back an older migration inside a test: 0161 (planner statistics after a large import,
 * #534: app_analyze_import_tables) is the newest migration (journal idx 127, after
 * 0160_earned_months_sessions_once, #501), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0160 (tests/db/rollback-0160.ts) runs
 * ROLLBACK_0161 first and REAPPLY_0160 (= UP_0160 + REAPPLY_0161) re-applies it last.
 * One function: nothing to clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0161 = readFileSync(path.join(DIR, "down", "0161_analyze_import_tables.sql"), "utf8");
export const UP_0161 = readFileSync(path.join(DIR, "0161_analyze_import_tables.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0161 is the newest migration: its down script. */
export const ROLLBACK_0161 = DOWN_0161;
/** Back after ROLLBACK_0161. */
export const REAPPLY_0161 = UP_0161;

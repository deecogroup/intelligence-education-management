/**
 * Rolling back an older migration inside a test: 0161 (planner statistics after a large import,
 * #534: app_analyze_import_tables) is journal idx 127, after 0160_earned_months_sessions_once (#501).
 * 0162 (message channel login, #81; tests/db/rollback-0162.ts, idx 128) is newer, so ROLLBACK_0161
 * runs ROLLBACK_0162 first and REAPPLY_0161 (= UP_0161 + REAPPLY_0162) re-applies it last. Every
 * older chain reaches both through ROLLBACK_0160 / REAPPLY_0160 (tests/db/rollback-0160.ts).
 * One function: nothing to clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0162, ROLLBACK_0162 } from "./rollback-0162";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0161 = readFileSync(path.join(DIR, "down", "0161_analyze_import_tables.sql"), "utf8");
export const UP_0161 = readFileSync(path.join(DIR, "0161_analyze_import_tables.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0162 is newer: ROLLBACK_0162 first, then 0161's down script. */
export const ROLLBACK_0161 = `${ROLLBACK_0162}\n${DOWN_0161}`;
/** Back after ROLLBACK_0161: 0161, then 0162. */
export const REAPPLY_0161 = `${UP_0161}\n${REAPPLY_0162}`;

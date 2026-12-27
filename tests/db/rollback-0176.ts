/**
 * Rolling back an older migration inside a test: 0176 (early renewal by the real end of a course, #638) is
 * the newest migration (journal idx 141, after 0175_import_teachers_rooms_classes), so every older chain
 * rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0175 (tests/db/rollback-0175.ts)
 * runs ROLLBACK_0176 first and REAPPLY_0175 (= UP_0175 + REAPPLY_0176) re-applies it last. Nothing to clear:
 * it replaces four functions, adds two and never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0176 = readFileSync(path.join(DIR, "down", "0176_early_renewal_pause_lessons_left.sql"), "utf8");
export const UP_0176 = readFileSync(path.join(DIR, "0176_early_renewal_pause_lessons_left.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0176 is the newest migration: its down script alone. */
export const ROLLBACK_0176 = DOWN_0176;
/** Back after ROLLBACK_0176. */
export const REAPPLY_0176 = UP_0176;

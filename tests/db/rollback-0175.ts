/**
 * Rolling back an older migration inside a test: 0175 (import of teachers, rooms and classes, #177) is the
 * newest migration (journal idx 140, after 0174_trial_confirmation_per_booking, #313), so every older chain rolls
 * it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0174 (tests/db/rollback-0174.ts)
 * runs ROLLBACK_0175 first and REAPPLY_0174 (= UP_0174 + REAPPLY_0175) re-applies it last. It refuses while
 * jobs of the new kinds, teacher contacts or import.teacher_linked entries exist; the seed has none.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0175 = readFileSync(path.join(DIR, "down", "0175_import_teachers_rooms_classes.sql"), "utf8");
export const UP_0175 = readFileSync(path.join(DIR, "0175_import_teachers_rooms_classes.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0175 is the newest migration: its down script alone. */
export const ROLLBACK_0175 = DOWN_0175;
/** Back after ROLLBACK_0175. */
export const REAPPLY_0175 = UP_0175;

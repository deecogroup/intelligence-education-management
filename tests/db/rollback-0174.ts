/**
 * Rolling back an older migration inside a test: 0174 (import of teachers, rooms and classes, #177) is the
 * newest migration (journal idx 139, after 0173_sibling_transfer_paused_renewal, #629), so every older chain rolls
 * it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0173 (tests/db/rollback-0173.ts)
 * runs ROLLBACK_0174 first and REAPPLY_0173 (= UP_0173 + REAPPLY_0174) re-applies it last. It refuses while
 * jobs of the new kinds, teacher contacts or import.teacher_linked entries exist; the seed has none.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0174 = readFileSync(path.join(DIR, "down", "0174_import_teachers_rooms_classes.sql"), "utf8");
export const UP_0174 = readFileSync(path.join(DIR, "0174_import_teachers_rooms_classes.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0174 is the newest migration: its down script alone. */
export const ROLLBACK_0174 = DOWN_0174;
/** Back after ROLLBACK_0174. */
export const REAPPLY_0174 = UP_0174;

/**
 * Rolling back an older migration inside a test: 0173 (import of teachers, rooms and classes, #177) is the
 * newest migration (journal idx 138, after 0172_sibling_enrolment_order, #112), so every older chain rolls
 * it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0172 (tests/db/rollback-0172.ts)
 * runs ROLLBACK_0173 first and REAPPLY_0172 (= UP_0172 + REAPPLY_0173) re-applies it last. It refuses while
 * jobs of the new kinds, teacher contacts or import.teacher_linked entries exist; the seed has none.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0173 = readFileSync(path.join(DIR, "down", "0173_import_teachers_rooms_classes.sql"), "utf8");
export const UP_0173 = readFileSync(path.join(DIR, "0173_import_teachers_rooms_classes.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0173 is the newest migration: its down script alone. */
export const ROLLBACK_0173 = DOWN_0173;
/** Back after ROLLBACK_0173. */
export const REAPPLY_0173 = UP_0173;

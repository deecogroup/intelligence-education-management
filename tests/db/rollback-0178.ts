/**
 * Rolling back an older migration inside a test: 0178 (custom student fields, #172) is the newest migration
 * (journal idx 141, after 0175_import_teachers_rooms_classes, #177), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0175 (tests/db/rollback-0175.ts) runs ROLLBACK_0178 first and
 * REAPPLY_0175 (= UP_0175 + REAPPLY_0178) re-applies it last. It refuses while custom fields or student_field.*
 * audit entries exist; the seed has none.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0178 = readFileSync(path.join(DIR, "down", "0178_student_custom_fields.sql"), "utf8");
export const UP_0178 = readFileSync(path.join(DIR, "0178_student_custom_fields.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0178 is the newest migration: its down script alone. */
export const ROLLBACK_0178 = DOWN_0178;
/** Back after ROLLBACK_0178. */
export const REAPPLY_0178 = UP_0178;

/**
 * Rolling back an older migration inside a test: 0179 (merging keeps custom field values, #645) is the newest
 * migration (journal idx 144, after 0177_teaching_margin_costs), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0177 (tests/db/rollback-0177.ts) runs ROLLBACK_0179 first
 * and REAPPLY_0177 re-applies it last. Nothing to clear: it replaces one function and never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0179 = readFileSync(path.join(DIR, "down", "0179_merge_keeps_custom_field_values.sql"), "utf8");
export const UP_0179 = readFileSync(path.join(DIR, "0179_merge_keeps_custom_field_values.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0179 is the newest migration: its down script alone. */
export const ROLLBACK_0179 = DOWN_0179;
/** Back after ROLLBACK_0179. */
export const REAPPLY_0179 = UP_0179;

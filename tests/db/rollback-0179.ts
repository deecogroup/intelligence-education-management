/**
 * Rolling back an older migration inside a test: 0179 (merging keeps custom field values, #645) is journal
 * idx 144, after 0177_teaching_margin_costs. 0180 (#162; tests/db/rollback-0180.ts) is newer: ROLLBACK_0179
 * runs ROLLBACK_0180 first and REAPPLY_0179 re-applies it last. Every older chain rolls 0179 back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0177 (tests/db/rollback-0177.ts) runs ROLLBACK_0179 first
 * and REAPPLY_0177 re-applies it last. Nothing to clear: it replaces one function and never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0180, ROLLBACK_0180 } from "./rollback-0180";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0179 = readFileSync(path.join(DIR, "down", "0179_merge_keeps_custom_field_values.sql"), "utf8");
export const UP_0179 = readFileSync(path.join(DIR, "0179_merge_keeps_custom_field_values.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0180 is newer: ROLLBACK_0180 first, then 0179's down script. */
export const ROLLBACK_0179 = `${ROLLBACK_0180}\n${DOWN_0179}`;
/** Back after ROLLBACK_0179: 0179, then 0180. */
export const REAPPLY_0179 = `${UP_0179}\n${REAPPLY_0180}`;

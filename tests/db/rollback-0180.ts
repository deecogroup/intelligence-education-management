/**
 * Rolling back an older migration inside a test: 0180 (weekly owner summary, #162) is the newest migration
 * (journal idx 145, after 0179_merge_keeps_custom_field_values), so every older chain
 * rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0179 (tests/db/rollback-0179.ts)
 * runs ROLLBACK_0180 first and REAPPLY_0179 (= UP_0179 + REAPPLY_0180) re-applies it last. Never refuses.
 * Deferred constraint checks run first: the down script alters staff_message.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0180 = readFileSync(path.join(DIR, "down", "0180_owner_weekly_summary.sql"), "utf8");
export const UP_0180 = readFileSync(path.join(DIR, "0180_owner_weekly_summary.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0180 is the newest migration: its down script alone. */
export const ROLLBACK_0180 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0180}`;
/** Back after ROLLBACK_0180. */
export const REAPPLY_0180 = UP_0180;

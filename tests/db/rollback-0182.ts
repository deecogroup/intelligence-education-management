/**
 * Rolling back an older migration inside a test: 0182 (weekly owner summary, #162) is the newest migration
 * (journal idx 146, after 0180_last_lesson_day_renewal_end), so every older chain
 * rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0180 (tests/db/rollback-0180.ts)
 * runs ROLLBACK_0182 first and REAPPLY_0180 (= UP_0180 + REAPPLY_0182) re-applies it last. Never refuses.
 * Deferred constraint checks run first: the down script alters staff_message.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0182 = readFileSync(path.join(DIR, "down", "0182_owner_weekly_summary.sql"), "utf8");
export const UP_0182 = readFileSync(path.join(DIR, "0182_owner_weekly_summary.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0182 is the newest migration: its down script alone. */
export const ROLLBACK_0182 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0182}`;
/** Back after ROLLBACK_0182. */
export const REAPPLY_0182 = UP_0182;

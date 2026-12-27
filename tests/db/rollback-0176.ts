/**
 * Rolling back an older migration inside a test: 0176 (weekly owner summary, #162) is the newest migration
 * (journal idx 140, after 0174_trial_confirmation_per_booking; 0175 is left for #177), so every older chain
 * rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0174 (tests/db/rollback-0174.ts)
 * runs ROLLBACK_0176 first and REAPPLY_0174 (= UP_0174 + REAPPLY_0176) re-applies it last. Never refuses.
 * Deferred constraint checks run first: the down script alters staff_message.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0176 = readFileSync(path.join(DIR, "down", "0176_owner_weekly_summary.sql"), "utf8");
export const UP_0176 = readFileSync(path.join(DIR, "0176_owner_weekly_summary.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0176 is the newest migration: its down script alone. */
export const ROLLBACK_0176 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0176}`;
/** Back after ROLLBACK_0176. */
export const REAPPLY_0176 = UP_0176;

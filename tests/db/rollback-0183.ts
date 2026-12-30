/**
 * Rolling back an older migration inside a test: 0183 (weekly owner summary, #162) is the newest migration
 * (journal idx 148, after 0182_promotion_conditions_jit_off), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0182 (tests/db/rollback-0182.ts) runs ROLLBACK_0183 first and
 * REAPPLY_0182 (= UP_0182 + REAPPLY_0183) re-applies it last. Never refuses.
 * Deferred constraint checks run first: the down script alters staff_message.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0183 = readFileSync(path.join(DIR, "down", "0183_owner_weekly_summary.sql"), "utf8");
export const UP_0183 = readFileSync(path.join(DIR, "0183_owner_weekly_summary.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0183 is the newest migration: its down script alone. */
export const ROLLBACK_0183 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0183}`;
/** Back after ROLLBACK_0183. */
export const REAPPLY_0183 = UP_0183;

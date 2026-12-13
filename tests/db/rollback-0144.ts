/**
 * Rolling back an older migration inside a test: 0144 (homework reminders, #129: the homework job's
 * list app_homework_reminders_due, its reader app_homework_reminder_items, and
 * app_message_render_values with exercise_count and exercise_titles) is the newest migration
 * (journal idx 111, after 0142_portal_link_class_change, #464), so every older chain rolls it back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0142 (tests/db/rollback-0142.ts) runs
 * ROLLBACK_0144 first and REAPPLY_0142 (= UP_0142 + REAPPLY_0144) re-applies it last, so 0144 is
 * reached only through 0142 (and every older chain only through 0142's). Its down script refuses
 * nothing (no table, column, CHECK, policy or audit action), so there is no CLEAR step. Pending
 * deferred trigger events (an enrolment inserted earlier in the test: enrolment_renewal_match) are
 * fired first (SET CONSTRAINTS ALL IMMEDIATE), as ROLLBACK_0142 did while it was the newest;
 * `pnpm db:rollback` runs the down script in a fresh transaction with nothing pending. It restores
 * 0139's app_message_render_values.
 *
 * 0143 (#130, PR 467) is not on main yet: whichever of the two merges second chains its rollback
 * after the other (ROLLBACK_0143 runs ROLLBACK_0144 first, or the reverse).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0144 = readFileSync(path.join(DIR, "down", "0144_homework_reminders.sql"), "utf8");
export const UP_0144 = readFileSync(path.join(DIR, "0144_homework_reminders.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0144 is the newest migration: pending deferred checks fired, then its down script. */
export const ROLLBACK_0144 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0144}`;
/** Back after ROLLBACK_0144. */
export const REAPPLY_0144 = UP_0144;

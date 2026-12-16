/**
 * Rolling back an older migration inside a test: 0144 (homework reminders, #129: the homework job's
 * list app_homework_reminders_due, its reader app_homework_reminder_items, and
 * app_message_render_values with exercise_count and exercise_titles), journal idx 112, after
 * 0143_message_templates_approval, #130. 0146 (portal homework due, #377; tests/db/rollback-0146.ts,
 * idx 113) is newer and calls app_homework_reminder_items, so ROLLBACK_0144 runs ROLLBACK_0146 first
 * (which fires pending deferred checks first) and REAPPLY_0144 (= UP_0144 + REAPPLY_0146) re-applies
 * it last. Every older chain rolls 0144 back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0143 (tests/db/rollback-0143.ts)
 * runs ROLLBACK_0144 first and REAPPLY_0143 (= UP_0143 + REAPPLY_0144) re-applies it last, so 0144
 * is reached only through 0143 (and every older chain, ROLLBACK_0142 included, only through
 * 0143's). Its down script refuses nothing (no table, column, CHECK, policy or audit action), so
 * there is no CLEAR step. Pending deferred trigger events are fired by ROLLBACK_0146 (SET
 * CONSTRAINTS ALL IMMEDIATE, moved there from here). It restores 0139's app_message_render_values (0140, 0142 and 0143 do not replace it).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0146, ROLLBACK_0146 } from "./rollback-0146";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0144 = readFileSync(path.join(DIR, "down", "0144_homework_reminders.sql"), "utf8");
export const UP_0144 = readFileSync(path.join(DIR, "0144_homework_reminders.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0146 (ROLLBACK_0146, which fires pending deferred checks first), then 0144's down script. */
export const ROLLBACK_0144 = `${ROLLBACK_0146}\n${DOWN_0144}`;
/** Back after ROLLBACK_0144: 0144, then 0146. */
export const REAPPLY_0144 = `${UP_0144}\n${REAPPLY_0146}`;

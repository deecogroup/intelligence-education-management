/**
 * Rolling back an older migration inside a test: 0146 (portal homework due, #377 item 1: the
 * portal home's reader app_portal_student_homework), journal idx 113, after
 * 0144_homework_reminders (#129; 0145 is reserved by another thread). 0147 (placement tests, #165;
 * tests/db/rollback-0147.ts, idx 114) is newer, so ROLLBACK_0146 runs ROLLBACK_0147 first (which
 * fires pending deferred checks first) and REAPPLY_0146 (= UP_0146 + REAPPLY_0147) re-applies it
 * last. Every older chain rolls 0146 back first, as `pnpm db:rollback` would (newest first):
 * ROLLBACK_0144 (tests/db/rollback-0144.ts) runs ROLLBACK_0146 first and REAPPLY_0144 (= UP_0144 +
 * REAPPLY_0146) re-applies it last, so 0146 is reached only through 0144 (and every older chain
 * only through 0144's). Its down script refuses nothing (no table, column, CHECK, policy or audit
 * action), so there is no CLEAR step. Pending deferred trigger events are fired by ROLLBACK_0147
 * (SET CONSTRAINTS ALL IMMEDIATE, moved there from here); `pnpm db:rollback` runs the down script
 * in a fresh transaction with nothing pending.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0147, ROLLBACK_0147 } from "./rollback-0147";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0146 = readFileSync(path.join(DIR, "down", "0146_portal_homework_due.sql"), "utf8");
export const UP_0146 = readFileSync(path.join(DIR, "0146_portal_homework_due.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0147 (ROLLBACK_0147, which fires pending deferred checks first), then 0146's down script. */
export const ROLLBACK_0146 = `${ROLLBACK_0147}\n${DOWN_0146}`;
/** Back after ROLLBACK_0146: 0146, then 0147. */
export const REAPPLY_0146 = `${UP_0146}\n${REAPPLY_0147}`;

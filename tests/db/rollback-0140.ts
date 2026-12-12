/**
 * Rolling back an older migration inside a test: 0140 (make-up credit of an ended enrolment, #450
 * item 1: makeup_credit_guard refuses to book a credit of an enrolment that is no longer active into
 * a separate make-up, 23514 makeup_credit_enrolment_ended) is the newest migration (journal idx 109,
 * after 0139_renewal_reminders, #128), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0139 (tests/db/rollback-0139.ts) runs
 * ROLLBACK_0140 first and REAPPLY_0139 (= UP_0139 + REAPPLY_0140) re-applies it last, so 0140 is
 * reached only through 0139 (and every older chain only through 0139's). Its down script refuses
 * nothing (no table, column, CHECK, policy or audit action), so there is no CLEAR step. Pending
 * deferred trigger events (an enrolment inserted earlier in the test: enrolment_renewal_match) are
 * fired first (SET CONSTRAINTS ALL IMMEDIATE), as ROLLBACK_0139 did while it was the newest;
 * `pnpm db:rollback` runs the down script in a fresh transaction with nothing pending. It restores
 * 0132's makeup_credit_guard.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0140 = readFileSync(path.join(DIR, "down", "0140_makeup_enrolment_ended_guard.sql"), "utf8");
export const UP_0140 = readFileSync(path.join(DIR, "0140_makeup_enrolment_ended_guard.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0140 is the newest migration: pending deferred checks fired, then its down script. */
export const ROLLBACK_0140 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0140}`;
/** Back after ROLLBACK_0140. */
export const REAPPLY_0140 = UP_0140;

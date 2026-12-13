/**
 * Rolling back an older migration inside a test: 0142 (signed portal links of class change
 * messages, #464: app_portal_link_create accepts class_change) is the newest migration (journal idx
 * 110, after 0140_makeup_enrolment_ended_guard, #450 item 1), so every older chain rolls it back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0140 (tests/db/rollback-0140.ts) runs
 * ROLLBACK_0142 first and REAPPLY_0140 (= UP_0140 + REAPPLY_0142) re-applies it last, so 0142 is
 * reached only through 0140 (and every older chain only through 0140's). Its down script refuses
 * nothing (no table, column, CHECK, policy or audit action), so there is no CLEAR step. Pending
 * deferred trigger events (an enrolment inserted earlier in the test: enrolment_renewal_match) are
 * fired first (SET CONSTRAINTS ALL IMMEDIATE), as ROLLBACK_0140 did while it was the newest;
 * `pnpm db:rollback` runs the down script in a fresh transaction with nothing pending. It restores
 * 0139's app_portal_link_create.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0142 = readFileSync(path.join(DIR, "down", "0142_portal_link_class_change.sql"), "utf8");
export const UP_0142 = readFileSync(path.join(DIR, "0142_portal_link_class_change.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0142 is the newest migration: pending deferred checks fired, then its down script. */
export const ROLLBACK_0142 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0142}`;
/** Back after ROLLBACK_0142. */
export const REAPPLY_0142 = UP_0142;

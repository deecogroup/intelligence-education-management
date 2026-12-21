/**
 * Rolling back an older migration inside a test: 0157 (manual discount follow-ups, #487-#489: the
 * proposer rule without the accountant, discounts.allow_self_approval, closing a waiting request
 * when its enrolment ends, the discount_request.closed notice and audit action) is the newest
 * migration (journal idx 123, after 0156_portal_sign_in_index, #158), so every older chain rolls it
 * back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0156 (tests/db/rollback-0156.ts)
 * runs ROLLBACK_0157 first and REAPPLY_0156 (= UP_0156 + REAPPLY_0157) re-applies it last, so 0157
 * is reached only through 0156 (and every older chain only through 0156's). Its down script refuses
 * while a closed request, a discount_request.closed notification or audit entry exists: a test
 * that closes a request and then rolls back an older migration removes those rows first.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0157 = readFileSync(path.join(DIR, "down", "0157_discount_request_followups.sql"), "utf8");
export const UP_0157 = readFileSync(path.join(DIR, "0157_discount_request_followups.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0157 is the newest migration: its down script (refuses on closed requests and their history). */
export const ROLLBACK_0157 = DOWN_0157;
/** Back after ROLLBACK_0157. */
export const REAPPLY_0157 = UP_0157;

/**
 * Rolling back an older migration inside a test: 0158 (manual discount follow-ups, #487-#489: the
 * proposer rule without the accountant, discounts.allow_self_approval, closing a waiting request
 * when its enrolment ends, the discount_request.closed notice and audit action) is the newest
 * migration (journal idx 124, after 0157_pay_commission_report_people, #414), so every older chain rolls it
 * back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0157 (tests/db/rollback-0157.ts)
 * runs ROLLBACK_0158 first and REAPPLY_0157 (= UP_0157 + REAPPLY_0158) re-applies it last, so 0158
 * is reached only through 0157 (and every older chain only through 0157's). Its down script refuses
 * while a closed request, a discount_request.closed notification or audit entry exists: a test
 * that closes a request and then rolls back an older migration removes those rows first.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0158 = readFileSync(path.join(DIR, "down", "0158_discount_request_followups.sql"), "utf8");
export const UP_0158 = readFileSync(path.join(DIR, "0158_discount_request_followups.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0158 is the newest migration: its down script (refuses on closed requests and their history). */
export const ROLLBACK_0158 = DOWN_0158;
/** Back after ROLLBACK_0158. */
export const REAPPLY_0158 = UP_0158;

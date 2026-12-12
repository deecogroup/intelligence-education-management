/**
 * Rolling back an older migration inside a test: 0138 (sibling and early-renewal discounts, #112:
 * enrolment_discount.condition_enrolment_id and pay_by, app_promotion_conditions and its core, and
 * the condition check in enrolment_discount_guard) is journal idx 107, after
 * 0137_slice_c_review_fixes (#450). 0139 (renewal reminders, #128; tests/db/rollback-0139.ts, idx
 * 108) is newer and calls app_promotion_conditions_core, so ROLLBACK_0138 runs ROLLBACK_0139 first
 * and REAPPLY_0138 (= UP_0138 + REAPPLY_0139) re-applies it last. Every older chain rolls 0138 back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0137 (tests/db/rollback-0137.ts)
 * runs ROLLBACK_0138 first and REAPPLY_0137 (= UP_0137 + REAPPLY_0138) re-applies it last, so 0138
 * is reached only through 0137 (and 0136's chain only through 0137's). Its down script refuses
 * while a sibling or early-renewal discount line exists; chains run on the seed, which has none,
 * so nothing is cleared. It restores 0084's enrolment_discount_guard. Dropping the foreign key to
 * enrolment alters enrolment, which Postgres refuses while the test's transaction has deferred
 * trigger events on it (an enrolment inserted earlier in the test: enrolment_renewal_match), so
 * they are fired first (SET CONSTRAINTS ALL IMMEDIATE, now at the start of ROLLBACK_0139, which
 * runs first); `pnpm db:rollback` runs the down script in a fresh transaction with nothing pending.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0139, ROLLBACK_0139 } from "./rollback-0139";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0138 = readFileSync(path.join(DIR, "down", "0138_sibling_early_renewal.sql"), "utf8");
export const UP_0138 = readFileSync(path.join(DIR, "0138_sibling_early_renewal.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0139 (ROLLBACK_0139, which fires pending deferred checks first), then 0138's down script. */
export const ROLLBACK_0138 = `${ROLLBACK_0139}\n${DOWN_0138}`;
/** Back after ROLLBACK_0138: 0138, then 0139. */
export const REAPPLY_0138 = `${UP_0138}\n${REAPPLY_0139}`;

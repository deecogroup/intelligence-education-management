/**
 * Rolling back an older migration inside a test: 0138 (sibling and early-renewal discounts, #112:
 * enrolment_discount.condition_enrolment_id and pay_by, app_promotion_conditions and its core, and
 * the condition check in enrolment_discount_guard) is the newest migration (journal idx 107, after
 * 0137_slice_c_review_fixes, #450), so every older chain rolls it back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0137 (tests/db/rollback-0137.ts) runs ROLLBACK_0138 first and
 * REAPPLY_0137 (= UP_0137 + REAPPLY_0138) re-applies it last, so 0138 is reached only through
 * 0137 (and 0136's chain only through 0137's). Its down script refuses
 * while a sibling or early-renewal discount line exists; chains run on the seed, which has none,
 * so nothing is cleared. It restores 0084's enrolment_discount_guard. Dropping the foreign key to
 * enrolment alters enrolment, which Postgres refuses while the test's transaction has deferred
 * trigger events on it (an enrolment inserted earlier in the test: enrolment_renewal_match), so
 * ROLLBACK_0138 fires them first (SET CONSTRAINTS ALL IMMEDIATE); `pnpm db:rollback` runs the down
 * script in a fresh transaction with nothing pending.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0138 = readFileSync(path.join(DIR, "down", "0138_sibling_early_renewal.sql"), "utf8");
export const UP_0138 = readFileSync(path.join(DIR, "0138_sibling_early_renewal.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0138 is the newest migration: pending deferred checks fired, then its down script. */
export const ROLLBACK_0138 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0138}`;
/** Back after ROLLBACK_0138. */
export const REAPPLY_0138 = UP_0138;

/**
 * Rolling back an older migration inside a test: 0138 (sibling and early-renewal discounts, #112:
 * enrolment_discount.condition_enrolment_id and pay_by, app_promotion_conditions and its core, and
 * the condition check in enrolment_discount_guard) is the newest migration (journal idx 106, after
 * 0136_payment_reminders, #119; 0137 is claimed by a parallel branch), so every older chain rolls
 * it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0136
 * (tests/db/rollback-0136.ts) runs ROLLBACK_0138 first and REAPPLY_0136 (= UP_0136 +
 * REAPPLY_0138) re-applies it last, so 0138 is reached only through 0136. Its down script refuses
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

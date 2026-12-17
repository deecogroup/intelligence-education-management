/**
 * Rolling back an older migration inside a test: 0148 (voucher discount lines, #148:
 * enrolment_discount.voucher_id with its key, index, foreign key and CHECKs, promotion_id nullable,
 * the voucher branch of enrolment_discount_guard, and the voucher.* / enrolment_gift.* audit
 * actions) is journal idx 115, after 0147_placement_tests (#165). 0149 (referral rewards, #149;
 * tests/db/rollback-0149.ts, idx 116) is newer, so ROLLBACK_0148 runs ROLLBACK_0149 first (which
 * fires pending deferred checks first) and REAPPLY_0148 (= UP_0148 + REAPPLY_0149) re-applies it
 * last. Every older chain rolls 0148 back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0147
 * (tests/db/rollback-0147.ts) runs ROLLBACK_0148 first and REAPPLY_0147 (= UP_0147 +
 * REAPPLY_0148) re-applies it last, so 0148 is reached only through 0147 (and every older chain
 * only through 0147's). Its down script refuses while a voucher discount line or a voucher.* /
 * enrolment_gift.* audit entry exists, so CLEAR_0148 removes them (owner role, FORCE RLS lifted
 * inside the test's rolled-back transaction; the lines' append-only delete policy is bypassed the
 * same way). Pending deferred trigger events (an enrolment inserted earlier in the test:
 * enrolment_renewal_match; a price with discount lines: enrolment_discount_agreed_price) are fired
 * first by ROLLBACK_0149 (SET CONSTRAINTS ALL IMMEDIATE, moved there from here); `pnpm db:rollback`
 * runs the down script in a fresh transaction with nothing pending. It restores 0147's audit action list,
 * 0138's enrolment_discount_guard and 0139's app_audit_action_category.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0149, ROLLBACK_0149 } from "./rollback-0149";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0148 = [
  "voucher.created",
  "voucher.updated",
  "voucher.withdrawn",
  "voucher.deleted",
  "enrolment_gift.recorded",
  "enrolment_gift.given",
  "enrolment_gift.removed",
] as const;
export const CLEAR_0148 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0148.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE enrolment_discount NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM enrolment_discount WHERE voucher_id IS NOT NULL;`,
  `ALTER TABLE enrolment_discount FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0148 = readFileSync(path.join(DIR, "down", "0148_voucher_discounts.sql"), "utf8");
export const UP_0148 = readFileSync(path.join(DIR, "0148_voucher_discounts.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0149 (ROLLBACK_0149, which fires pending deferred checks first), then 0148's rows cleared and its down script. */
export const ROLLBACK_0148 = `${ROLLBACK_0149}\n${CLEAR_0148}\n${DOWN_0148}`;
/** Back after ROLLBACK_0148 (the cleared rows stay gone; the test's transaction is rolled back): 0148, then 0149. */
export const REAPPLY_0148 = `${UP_0148}\n${REAPPLY_0149}`;

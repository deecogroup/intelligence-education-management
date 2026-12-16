/**
 * Rolling back an older migration inside a test: 0148 (voucher discount lines, #148:
 * enrolment_discount.voucher_id with its key, index, foreign key and CHECKs, promotion_id nullable,
 * the voucher branch of enrolment_discount_guard, and the voucher.* / enrolment_gift.* audit
 * actions) is the newest migration (journal idx 115, after 0147_placement_tests, #165), so every
 * older chain rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0147
 * (tests/db/rollback-0147.ts) runs ROLLBACK_0148 first and REAPPLY_0147 (= UP_0147 +
 * REAPPLY_0148) re-applies it last, so 0148 is reached only through 0147 (and every older chain
 * only through 0147's). Its down script refuses while a voucher discount line or a voucher.* /
 * enrolment_gift.* audit entry exists, so CLEAR_0148 removes them (owner role, FORCE RLS lifted
 * inside the test's rolled-back transaction; the lines' append-only delete policy is bypassed the
 * same way). Pending deferred trigger events (an enrolment inserted earlier in the test:
 * enrolment_renewal_match; a price with discount lines: enrolment_discount_agreed_price) are fired
 * first (SET CONSTRAINTS ALL IMMEDIATE, moved here from ROLLBACK_0147); `pnpm db:rollback` runs the
 * down script in a fresh transaction with nothing pending. It restores 0147's audit action list,
 * 0138's enrolment_discount_guard and 0139's app_audit_action_category.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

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
/** 0148 is the newest migration: pending deferred checks fired, its rows cleared, then its down script. */
export const ROLLBACK_0148 = `SET CONSTRAINTS ALL IMMEDIATE;\n${CLEAR_0148}\n${DOWN_0148}`;
/** Back after ROLLBACK_0148 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0148 = UP_0148;

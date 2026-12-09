/**
 * Rolling back a migration older than 0055 inside a test (0056 first, see below): 0055 (commission, referrals, vouchers,
 * gifts, discount requests, targets) references payment, refund, commission_accrual_job, lead,
 * guardian, promotion and course, so it is rolled back first, as `pnpm db:rollback` would (newest
 * first). Its down script refuses while rows exist, so they are cleared first (owner role, inside
 * the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

/** Children first. */
export const TABLES_0055 = [
  "commission_line",
  "commission_statement",
  "commission_rule",
  "sales_target",
  "discount_request",
  "enrolment_gift",
  "voucher",
  "referral",
] as const;

export const CLEAR_0055 = TABLES_0055.map((t) => `ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY; DELETE FROM ${t};`).join("\n");
export const DOWN_0055 = readFileSync(path.join(DIR, "down", "0055_commission_referrals.sql"), "utf8");
export const UP_0055 = readFileSync(path.join(DIR, "0055_commission_referrals.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Clear the rows and run 0055's down script. */
export const ROLLBACK_0055 = `${CLEAR_0055}\n${DOWN_0055}`;

/**
 * 0056 (#120, overdue enrolment block) comes after 0055 and is rolled back before it. Its down
 * refuses while audit_log holds enrolment.overdue_override entries: call
 * `dropAuditRowsOutside(tx, [DOWN_0056, ...older downs])` first. 0056 does not depend on 0055, so
 * a test that re-applies older migrations may re-apply `UP_0056` without re-applying 0055.
 */
export const DOWN_0056 = readFileSync(path.join(DIR, "down", "0056_overdue_enrolment_block.sql"), "utf8");
export const UP_0056 = readFileSync(path.join(DIR, "0056_overdue_enrolment_block.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first, as `pnpm db:rollback` would: 0056, then 0055 (rows cleared). */
export const ROLLBACK_0056_0055 = `${DOWN_0056}\n${ROLLBACK_0055}`;

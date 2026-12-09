/**
 * Rolling back a migration older than 0055 inside a test: 0055 (commission, referrals, vouchers,
 * gifts, discount requests, targets) references payment, refund, commission_accrual_job, lead,
 * guardian, promotion and course, so it is rolled back first, as `pnpm db:rollback` would (newest
 * first). Its down script refuses while rows exist, so they are cleared first (owner role, inside
 * the test's rolled-back transaction). The migrations after it are rolled back before it:
 * ROLLBACK_0055 runs 0057's rollback (tests/db/rollback-0057.ts, which rolls 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, 0063, 0061, 0060
 * and 0059 back first), then 0056's, then 0055's.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0057 } from "./rollback-0057";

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
/**
 * 0056 (#120, overdue enrolment block) comes after 0055 and before 0057. Its down refuses while
 * audit_log holds enrolment.overdue_override entries: call
 * `dropAuditRowsOutside(tx, [DOWN_0056, ...older downs])` first. 0056 does not depend on 0055, so
 * a test that re-applies older migrations may re-apply `UP_0056` without re-applying 0055.
 */
export const DOWN_0056 = readFileSync(path.join(DIR, "down", "0056_overdue_enrolment_block.sql"), "utf8");
export const UP_0056 = readFileSync(path.join(DIR, "0056_overdue_enrolment_block.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/**
 * Newest first, as `pnpm db:rollback` would: 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, 0063, 0061, 0060, 0059 and 0057 (their audit entries cleared), 0056, then 0055
 * (rows cleared). Clear the override entries first (see DOWN_0056).
 */
export const ROLLBACK_0055 = `${ROLLBACK_0057}
${DOWN_0056}
${CLEAR_0055}
${DOWN_0055}`;

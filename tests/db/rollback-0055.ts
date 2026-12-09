/**
 * Rolling back a migration older than 0055 inside a test: 0055 (commission, referrals, vouchers,
 * gifts, discount requests, targets) references payment, refund, commission_accrual_job, lead,
 * guardian, promotion and course, so it is rolled back first, as `pnpm db:rollback` would (newest
 * first). Its down script refuses while rows exist, so they are cleared first (owner role, inside
 * the test's rolled-back transaction). 0057 depends on 0055's tables, so ROLLBACK_0055 rolls 0057
 * back first (tests/db/rollback-0057.ts).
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
/** Roll 0057 back, clear the rows and run 0055's down script. */
export const ROLLBACK_0055 = `${ROLLBACK_0057}\n${CLEAR_0055}\n${DOWN_0055}`;

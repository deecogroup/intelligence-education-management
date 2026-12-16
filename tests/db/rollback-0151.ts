/**
 * Rolling back an older migration inside a test: 0151 (manual discounts, #147:
 * enrolment_discount.discount_request_id and origin_revision with their key, index, foreign key and
 * CHECKs, discount_request_tenant_id_enrolment_key, the discount request notification kinds, the
 * settings readers, app_discount_request_decide, app_enrolment_discount_pending, the replaced
 * guards and checks, and the discount_request.* audit actions) is the newest migration (journal idx
 * 116, after 0148_voucher_discounts; 0149 and 0150 are claimed by open pull requests), so every
 * older chain rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0148
 * (tests/db/rollback-0148.ts) runs ROLLBACK_0151 first and REAPPLY_0148 (= UP_0148 + REAPPLY_0151)
 * re-applies it last, so 0151 is reached only through 0148 (and every older chain only through
 * 0148's). Its down script refuses while a manual or copied discount line, a decided discount
 * request, a discount request notification or a discount_request.* audit entry exists, so CLEAR_0151
 * removes them (owner role, FORCE RLS lifted inside the test's rolled-back transaction; the lines'
 * append-only delete policy is bypassed the same way). Pending deferred trigger events are fired
 * first (SET CONSTRAINTS ALL IMMEDIATE, moved here from ROLLBACK_0148); `pnpm db:rollback` runs the
 * down script in a fresh transaction with nothing pending.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0151 = [
  "discount_request.proposed",
  "discount_request.approved",
  "discount_request.declined",
  "discount_request.withdrawn",
] as const;
export const CLEAR_0151 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0151.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE notification NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM notification WHERE entity_type = 'discount_request';`,
  `ALTER TABLE notification FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE enrolment_discount NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM enrolment_discount WHERE discount_request_id IS NOT NULL OR origin_revision IS NOT NULL;`,
  `ALTER TABLE enrolment_discount FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE discount_request NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM discount_request WHERE status <> 'pending';`,
  `ALTER TABLE discount_request FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0151 = readFileSync(path.join(DIR, "down", "0151_manual_discounts.sql"), "utf8");
export const UP_0151 = readFileSync(path.join(DIR, "0151_manual_discounts.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0151 is the newest migration: pending deferred checks fired, its rows cleared, then its down script. */
export const ROLLBACK_0151 = `SET CONSTRAINTS ALL IMMEDIATE;\n${CLEAR_0151}\n${DOWN_0151}`;
/** Back after ROLLBACK_0151 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0151 = UP_0151;

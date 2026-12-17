/**
 * Rolling back an older migration inside a test: 0151 (manual discounts, #147:
 * enrolment_discount.discount_request_id and origin_revision with their key, index, foreign key and
 * CHECKs, discount_request_tenant_id_enrolment_key, the discount request notification kinds, the
 * settings readers, app_discount_request_decide, app_enrolment_discount_pending, the replaced
 * guards and checks, and the discount_request.* audit actions) is journal idx 117, after
 * 0149_referral_rewards (#149; 0150 is not used). 0152 (consent withdrawal, #175;
 * tests/db/rollback-0152.ts, idx 118) is newer, so ROLLBACK_0151 runs ROLLBACK_0152 first (which
 * fires pending deferred checks first) and REAPPLY_0151 (= UP_0151 + REAPPLY_0152) re-applies it
 * last. Every older chain rolls 0151 back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0149 (tests/db/rollback-0149.ts) runs
 * ROLLBACK_0151 first and REAPPLY_0149 (= UP_0149 + REAPPLY_0151) re-applies it last, so 0151 is
 * reached only through 0149 (and every older chain only through 0149's). Its down script refuses while a manual or copied discount line, a decided discount
 * request, a discount request notification or a discount_request.* audit entry exists, so CLEAR_0151
 * removes them (owner role, FORCE RLS lifted inside the test's rolled-back transaction; the lines'
 * append-only delete policy is bypassed the same way). Pending deferred trigger events are fired
 * first by ROLLBACK_0152 (SET CONSTRAINTS ALL IMMEDIATE, moved there from here); `pnpm db:rollback`
 * runs the down script in a fresh transaction with nothing pending.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0152, ROLLBACK_0152 } from "./rollback-0152";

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
/** Newest first: 0152 (ROLLBACK_0152, which fires pending deferred checks first), then 0151's rows cleared and its down script. */
export const ROLLBACK_0151 = `${ROLLBACK_0152}\n${CLEAR_0151}\n${DOWN_0151}`;
/** Back after ROLLBACK_0151 (the cleared rows stay gone; the test's transaction is rolled back): 0151, then 0152. */
export const REAPPLY_0151 = `${UP_0151}\n${REAPPLY_0152}`;

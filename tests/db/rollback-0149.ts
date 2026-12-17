/**
 * Rolling back an older migration inside a test: 0149 (referral rewards, #149: referral
 * .reward_voucher_id, follow_up_task.referral_id and kind 'referral', the notification kind
 * referral.rewarded, the reward job app_referral_reward_pending with its setting readers, the
 * referral_guard / follow_up_task_guard / voucher_insert changes and the referral.* audit actions)
 * is journal idx 116, after 0148_voucher_discounts (#148). 0151 (manual discounts, #147;
 * tests/db/rollback-0151.ts, idx 117) is newer, so ROLLBACK_0149 runs ROLLBACK_0151 first (which
 * fires pending deferred checks first) and REAPPLY_0149 (= UP_0149 + REAPPLY_0151) re-applies it
 * last. Every older chain rolls 0149 back first, as `pnpm db:rollback` would (newest first):
 * ROLLBACK_0148 (tests/db/rollback-0148.ts) runs ROLLBACK_0149 first and REAPPLY_0148 (= UP_0148 +
 * REAPPLY_0149) re-applies it last, so 0149 is reached only through 0148 (and every older chain
 * only through 0148's). Its down script refuses while a rewarded referral, a referral task, a
 * referral.rewarded notification or a referral.* audit entry exists, so CLEAR_0149 removes them
 * (owner role, FORCE RLS lifted inside the test's rolled-back transaction; the tasks' delete-false
 * policy and the rewarded referral's delete policy are bypassed the same way). The reward vouchers
 * stay (ordinary vouchers once the link column is gone). Pending deferred trigger events are fired
 * first by ROLLBACK_0151 (SET CONSTRAINTS ALL IMMEDIATE, moved there from here). It restores 0148's audit
 * action list, 0055's referral_guard and voucher_insert, 0136's follow_up_task_guard and 0148's
 * app_audit_action_category.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0151, ROLLBACK_0151 } from "./rollback-0151";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0149 = [
  "referral.recorded",
  "referral.guardian_changed",
  "referral.removed",
  "referral.rewarded",
  "referral.list_viewed",
] as const;
export const CLEAR_0149 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0149.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE notification NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM notification WHERE kind = 'referral.rewarded';`,
  `ALTER TABLE notification FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE follow_up_task NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM follow_up_task WHERE kind = 'referral' OR referral_id IS NOT NULL;`,
  `ALTER TABLE follow_up_task FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE referral NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM referral WHERE status = 'rewarded' OR reward_voucher_id IS NOT NULL;`,
  `ALTER TABLE referral FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0149 = readFileSync(path.join(DIR, "down", "0149_referral_rewards.sql"), "utf8");
export const UP_0149 = readFileSync(path.join(DIR, "0149_referral_rewards.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0151 (ROLLBACK_0151, which fires pending deferred checks first), then 0149's rows cleared and its down script. */
export const ROLLBACK_0149 = `${ROLLBACK_0151}\n${CLEAR_0149}\n${DOWN_0149}`;
/** Back after ROLLBACK_0149 (the cleared rows stay gone; the test's transaction is rolled back): 0149, then 0151. */
export const REAPPLY_0149 = `${UP_0149}\n${REAPPLY_0151}`;

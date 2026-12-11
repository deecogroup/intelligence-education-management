/**
 * Rolling back an older migration inside a test: 0118 (staff invitations and user administration,
 * #77: staff_invitation_token, the app_user / user_branch write policies and triggers, the resend
 * trigger on staff_message, the four invitation definers and the user.* audit actions; journal
 * idx 93, after 0117_closure_replan, #102). 0119 (portal payments, #132; tests/db/rollback-0119.ts)
 * is newer, so ROLLBACK_0118 runs ROLLBACK_0119 first and REAPPLY_0118 (= UP_0118 + REAPPLY_0119)
 * re-applies it last. Every older chain rolls 0118 back first, as `pnpm db:rollback` would
 * (newest first): ROLLBACK_0117
 * (tests/db/rollback-0117.ts) runs ROLLBACK_0118 first and REAPPLY_0117 (= UP_0117 +
 * REAPPLY_0118) re-applies it last, and every older chain goes through them. Its down script
 * refuses while user.* audit entries exist, so CLEAR_0118 removes them first (owner role, inside
 * the test's rolled-back transaction); the links are dropped by the down script itself.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0119, ROLLBACK_0119 } from "./rollback-0119";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0118 = [
  "user.invited",
  "user.invitation_resent",
  "user.invitation_accepted",
  "user.updated",
  "user.role_changed",
  "user.branches_changed",
  "user.deactivated",
  "user.reactivated",
] as const;
export const CLEAR_0118 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0118.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0118 = readFileSync(path.join(DIR, "down", "0118_staff_invitations.sql"), "utf8");
export const UP_0118 = readFileSync(path.join(DIR, "0118_staff_invitations.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0119 (ROLLBACK_0119), then 0118's audit entries cleared, then its down script. */
export const ROLLBACK_0118 = `${ROLLBACK_0119}\n${CLEAR_0118}\n${DOWN_0118}`;
/** Back after ROLLBACK_0118: 0118, then 0119 (the cleared entries and the links stay gone; the test's transaction is rolled back). */
export const REAPPLY_0118 = `${UP_0118}\n${REAPPLY_0119}`;

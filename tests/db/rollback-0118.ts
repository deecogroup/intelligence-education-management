/**
 * Rolling back an older migration inside a test: 0118 (staff invitations and user administration,
 * #77: staff_invitation_token, the app_user / user_branch write policies and triggers, the resend
 * trigger on staff_message, the four invitation definers and the user.* audit actions) is the
 * newest migration (journal idx 92, after 0116_class_assessments, #173), so every older chain rolls
 * it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0116
 * (tests/db/rollback-0116.ts) runs ROLLBACK_0118 first and REAPPLY_0116 (= UP_0116 +
 * REAPPLY_0118) re-applies it last, and every older chain goes through them. Its down script
 * refuses while user.* audit entries exist, so CLEAR_0118 removes them first (owner role, inside
 * the test's rolled-back transaction); the links are dropped by the down script itself.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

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
/** 0118 is the newest migration: its audit entries cleared, then its down script. */
export const ROLLBACK_0118 = `${CLEAR_0118}\n${DOWN_0118}`;
/** Back after ROLLBACK_0118 (the cleared entries and the links stay gone; the test's transaction is rolled back). */
export const REAPPLY_0118 = UP_0118;

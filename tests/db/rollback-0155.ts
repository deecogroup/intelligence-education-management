/**
 * Rolling back an older migration inside a test: 0155 (owner alerts, #161: owner_alert with its
 * policies, guard and notify trigger, app_can_write_owner_alert, the owner-role read twins of
 * discount_request and payroll_period for the system actor, app_owner_alert_measures and the
 * owner_alert.opened notification kind) is journal idx 121, after 0154_consent_withdrawal (#175).
 * 0156 (the portal sign-in audit index, #158; tests/db/rollback-0156.ts, idx 122) is newer, so
 * ROLLBACK_0155 runs ROLLBACK_0156 first and REAPPLY_0155 (= UP_0155 + REAPPLY_0156) re-applies it
 * last. Every older chain rolls 0155 back first, as `pnpm db:rollback` would (newest first):
 * ROLLBACK_0154 (tests/db/rollback-0154.ts) runs ROLLBACK_0155 first and REAPPLY_0154 (= UP_0154 +
 * REAPPLY_0155) re-applies it last, so 0155 is reached only through 0154
 * (and every older chain only through 0154's). Its down script never refuses: alerts are the job's
 * state, so it deletes the owner_alert notifications and drops the table (the seeded alerts go
 * with it; a re-apply leaves the table empty until the next job run). Pending deferred trigger
 * events (an enrolment inserted earlier in the test: enrolment_renewal_match) are fired first (SET
 * CONSTRAINTS ALL IMMEDIATE, moved here from ROLLBACK_0154); `pnpm db:rollback` runs the down
 * script in a fresh transaction with nothing pending.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0156, ROLLBACK_0156 } from "./rollback-0156";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0155 = readFileSync(path.join(DIR, "down", "0155_owner_alerts.sql"), "utf8");
export const UP_0155 = readFileSync(path.join(DIR, "0155_owner_alerts.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0156 is newer: pending deferred checks fired, ROLLBACK_0156, then its down script (nothing to clear). */
export const ROLLBACK_0155 = `SET CONSTRAINTS ALL IMMEDIATE;\n${ROLLBACK_0156}\n${DOWN_0155}`;
/** Back after ROLLBACK_0155 (owner_alert is empty again; the test's transaction is rolled back): 0155, then 0156. */
export const REAPPLY_0155 = `${UP_0155}\n${REAPPLY_0156}`;

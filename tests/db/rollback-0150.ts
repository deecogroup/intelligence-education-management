/**
 * Rolling back an older migration inside a test: 0150 (data export, #181: the data_export table,
 * the data_export_ready staff message type, the data_export.* audit actions and
 * app_staff_message_recipient with the export link) is the newest migration (journal idx 117, after
 * 0149_referral_rewards, #149), so every older chain rolls it back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0149 (tests/db/rollback-0149.ts) runs ROLLBACK_0150 first and
 * REAPPLY_0149 (= UP_0149 + REAPPLY_0150) re-applies it last, so 0150 is reached only through
 * 0149 (and every older chain only through 0149's). Its down script refuses while an export is
 * queued, running or ready, a data_export_ready staff message exists or a data_export.* audit entry
 * exists; the seed has one failed export per center (not refused), and tests that roll back call
 * dropAuditRowsOutside first (tests/db/audit-rollback.ts). Pending deferred trigger events (an
 * enrolment inserted earlier in the test: enrolment_renewal_match) are fired first (SET
 * CONSTRAINTS ALL IMMEDIATE, moved here from ROLLBACK_0149); `pnpm db:rollback` runs the down
 * script in a fresh transaction with nothing pending.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0150 = readFileSync(path.join(DIR, "down", "0150_data_export.sql"), "utf8");
export const UP_0150 = readFileSync(path.join(DIR, "0150_data_export.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0150 is the newest migration: pending deferred checks fired, then its down script. */
export const ROLLBACK_0150 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0150}`;
/** Back after ROLLBACK_0150. */
export const REAPPLY_0150 = UP_0150;

/**
 * Rolling back an older migration inside a test: 0152 (data export, #181: the data_export table,
 * the data_export_ready staff message type, the data_export.* audit actions and
 * app_staff_message_recipient with the export link) is the newest migration (journal idx 118, after
 * 0151_manual_discounts, #147; 0150 is not used), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0151 (tests/db/rollback-0151.ts) runs
 * ROLLBACK_0152 first and REAPPLY_0151 (= UP_0151 + REAPPLY_0152) re-applies it last, so 0152 is
 * reached only through 0151 (and every older chain only through 0151's). Its down script refuses while an export is
 * queued, running or ready, a data_export_ready staff message exists or a data_export.* audit entry
 * exists; the seed has one failed export per center (not refused), and tests that roll back call
 * dropAuditRowsOutside first (tests/db/audit-rollback.ts). Pending deferred trigger events (an
 * enrolment inserted earlier in the test: enrolment_renewal_match) are fired first (SET
 * CONSTRAINTS ALL IMMEDIATE, moved here from ROLLBACK_0151); `pnpm db:rollback` runs the down
 * script in a fresh transaction with nothing pending.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0152 = readFileSync(path.join(DIR, "down", "0152_data_export.sql"), "utf8");
export const UP_0152 = readFileSync(path.join(DIR, "0152_data_export.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0152 is the newest migration: pending deferred checks fired, then its down script. */
export const ROLLBACK_0152 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0152}`;
/** Back after ROLLBACK_0152. */
export const REAPPLY_0152 = UP_0152;

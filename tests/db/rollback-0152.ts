/**
 * Rolling back an older migration inside a test: 0152 (data export, #181: the data_export table,
 * the data_export_ready staff message type, the data_export.* audit actions and
 * app_staff_message_recipient with the export link) is journal idx 118, after
 * 0151_manual_discounts (#147; 0150 is not used). 0154 (consent withdrawal, #175;
 * tests/db/rollback-0154.ts, idx 119) is newer, so ROLLBACK_0152 runs ROLLBACK_0154 first (which
 * fires pending deferred checks first) and REAPPLY_0152 (= UP_0152 + REAPPLY_0154) re-applies it
 * last. Every older chain rolls 0152 back first, as `pnpm db:rollback` would (newest first):
 * ROLLBACK_0151 (tests/db/rollback-0151.ts) runs ROLLBACK_0152 first and REAPPLY_0151 (= UP_0151 +
 * REAPPLY_0152) re-applies it last, so 0152 is reached only through 0151 (and every older chain only
 * through 0151's). Its down script refuses while an export is queued, running or ready, a
 * data_export_ready staff message exists or a data_export.* audit entry exists; the seed has one
 * failed export per center (not refused), and tests that roll back call dropAuditRowsOutside first
 * (tests/db/audit-rollback.ts). Pending deferred trigger events are fired first by ROLLBACK_0154
 * (SET CONSTRAINTS ALL IMMEDIATE, moved there from here); `pnpm db:rollback` runs the down script in
 * a fresh transaction with nothing pending.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0154, ROLLBACK_0154 } from "./rollback-0154";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0152 = readFileSync(path.join(DIR, "down", "0152_data_export.sql"), "utf8");
export const UP_0152 = readFileSync(path.join(DIR, "0152_data_export.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0154 is newer: ROLLBACK_0154 first (it fires pending deferred checks), then 0152's down script. */
export const ROLLBACK_0152 = `${ROLLBACK_0154}\n${DOWN_0152}`;
/** Back after ROLLBACK_0152 (0154's cleared rows stay gone; the test's transaction is rolled back): 0152, then 0154. */
export const REAPPLY_0152 = `${UP_0152}\n${REAPPLY_0154}`;

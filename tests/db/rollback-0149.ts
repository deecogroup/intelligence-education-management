/**
 * Rolling back an older migration inside a test: 0149 (data export, #181: the data_export table,
 * the data_export_ready staff message type, the data_export.* audit actions and
 * app_staff_message_recipient with the export link) is the newest migration (journal idx 116, after
 * 0148_voucher_discounts, #148), so every older chain rolls it back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0148 (tests/db/rollback-0148.ts) runs ROLLBACK_0149 first and
 * REAPPLY_0148 (= UP_0148 + REAPPLY_0149) re-applies it last, so 0149 is reached only through
 * 0148 (and every older chain, ROLLBACK_0147 included, only through 0148's). Its down script
 * refuses while an export is queued, running or ready, a data_export_ready staff message exists or a
 * data_export.* audit entry exists; the seed has one failed export per center (not refused), and
 * tests that roll back call dropAuditRowsOutside first (tests/db/audit-rollback.ts). Pending
 * deferred trigger events (an enrolment inserted earlier in the test: enrolment_renewal_match) are
 * fired first (SET CONSTRAINTS ALL IMMEDIATE, moved here from ROLLBACK_0148); `pnpm db:rollback`
 * runs the down script in a fresh transaction with nothing pending.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0149 = readFileSync(path.join(DIR, "down", "0149_data_export.sql"), "utf8");
export const UP_0149 = readFileSync(path.join(DIR, "0149_data_export.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0149 is the newest migration: pending deferred checks fired, then its down script. */
export const ROLLBACK_0149 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0149}`;
/** Back after ROLLBACK_0149. */
export const REAPPLY_0149 = UP_0149;

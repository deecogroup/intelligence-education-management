/**
 * Rolling back an older migration inside a test: 0153 (merging duplicate records, #171: record_merge,
 * the merged columns and status, the nullable parent phone, the merge marker and guards, the replaced
 * guard bodies and policies, the deferrable student-id keys, the merge and conflict functions and the
 * student.merged / guardian.merged audit actions) is journal idx 119, after 0152_data_export (#181).
 * 0154 (consent withdrawal, #175; tests/db/rollback-0154.ts, idx 120) is newer, so ROLLBACK_0153 runs
 * ROLLBACK_0154 first (which fires pending deferred checks first) and REAPPLY_0153 (= UP_0153 +
 * REAPPLY_0154) re-applies it last. Every older chain rolls 0153 back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0152 (tests/db/rollback-0152.ts) runs ROLLBACK_0153 first and
 * REAPPLY_0152 (= UP_0152 + REAPPLY_0153) re-applies it last, so 0153 is reached only through 0152
 * (and every older chain only through 0152's). Its down script refuses once a merge was made (a
 * merged record, a record_merge row or a #171 audit entry). The seed merges one pair of parents per
 * center (scripts/db/seed-lib.mts, seedGuardianMerge: two parents with no children), so CLEAR_0153
 * first removes merged parents and the merge log (rows the down script cannot hold); merged students
 * are never cleared (tests that merge students run in rolled-back transactions). Pending deferred trigger events (an enrolment inserted earlier in
 * the test: enrolment_renewal_match) are fired first by ROLLBACK_0154 (SET CONSTRAINTS ALL IMMEDIATE,
 * moved there from here); `pnpm db:rollback` runs the down script in a fresh transaction with nothing
 * pending.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0154, ROLLBACK_0154 } from "./rollback-0154";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0153 = readFileSync(path.join(DIR, "down", "0153_record_merge.sql"), "utf8");
export const UP_0153 = readFileSync(path.join(DIR, "0153_record_merge.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/**
 * The seeded parent merges: the merge log, then the merged (archived, childless) parent records.
 * Row security is lifted for the owner role in the test's transaction only (no role may delete these).
 */
export const CLEAR_0153 = [
  `ALTER TABLE record_merge NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE guardian NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM record_merge WHERE kind = 'guardian';`,
  `DELETE FROM guardian WHERE merged_into_id IS NOT NULL;`,
  `ALTER TABLE guardian FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE record_merge FORCE ROW LEVEL SECURITY;`,
].join("\n");
/** 0154 is newer: ROLLBACK_0154 first (it fires pending deferred checks), the seeded merges cleared, then 0153's down script. */
export const ROLLBACK_0153 = `${ROLLBACK_0154}\n${CLEAR_0153}\n${DOWN_0153}`;
/** Back after ROLLBACK_0153 (cleared rows stay gone; the test's transaction is rolled back): 0153, then 0154. */
export const REAPPLY_0153 = `${UP_0153}\n${REAPPLY_0154}`;

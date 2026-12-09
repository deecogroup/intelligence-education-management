/**
 * Rolling back an older migration inside a test: 0080 (commission new/renewal tie-break, #290)
 * replaces app_commission_enrolment_kind (0055's), so it is rolled back first, as
 * `pnpm db:rollback` would (newest first). It is the newest migration (journal idx 67, after
 * 0077_student_leaving); its down script restores 0055's function verbatim and has no
 * precondition, so nothing is cleared first. ROLLBACK_0077 (tests/db/rollback-0077.ts) runs
 * ROLLBACK_0080 first and REAPPLY_0077 re-applies UP_0080 after UP_0077; every older chain
 * (ROLLBACK_0075, ROLLBACK_0073, ... ROLLBACK_0055) uses those, so it rolls 0080 back first and
 * re-applies it last.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0080 = readFileSync(path.join(DIR, "down", "0080_commission_kind_tiebreak.sql"), "utf8");
export const UP_0080 = readFileSync(path.join(DIR, "0080_commission_kind_tiebreak.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0080 is the newest migration (no precondition). */
export const ROLLBACK_0080 = DOWN_0080;
/** Back after ROLLBACK_0080. */
export const REAPPLY_0080 = UP_0080;

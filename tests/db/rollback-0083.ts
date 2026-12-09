/**
 * Rolling back an older migration inside a test: 0083 (commission new/renewal tie-break, #290)
 * replaces app_commission_enrolment_kind (0055's), so it is rolled back first, as
 * `pnpm db:rollback` would (newest first). It is the newest migration (journal idx 69, after
 * 0082_makeup_credits); its down script restores 0055's function verbatim (no migration between
 * 0055 and 0083 redefines it) and has no precondition, so nothing is cleared first.
 * ROLLBACK_0082 (tests/db/rollback-0082.ts) runs ROLLBACK_0083 first and REAPPLY_0082 re-applies
 * UP_0083 after UP_0082; REAPPLY_0079 uses REAPPLY_0082 and ROLLBACK_0077 / REAPPLY_0077 use
 * ROLLBACK_0079 / REAPPLY_0079, so every older chain (ROLLBACK_0075, ROLLBACK_0073, ...
 * ROLLBACK_0055) rolls 0083 back first and re-applies it last.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0083 = readFileSync(path.join(DIR, "down", "0083_commission_kind_tiebreak.sql"), "utf8");
export const UP_0083 = readFileSync(path.join(DIR, "0083_commission_kind_tiebreak.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0083 is the newest migration (no precondition). */
export const ROLLBACK_0083 = DOWN_0083;
/** Back after ROLLBACK_0083. */
export const REAPPLY_0083 = UP_0083;

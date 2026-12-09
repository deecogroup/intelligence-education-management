/**
 * Rolling back an older migration inside a test: 0083 (commission new/renewal tie-break, #290)
 * replaces app_commission_enrolment_kind (0055's), so it is rolled back first, as
 * `pnpm db:rollback` would (newest first). Journal idx 69, after 0082_makeup_credits; its down
 * script restores 0055's function verbatim (no migration between 0055 and 0083 redefines it) and
 * has no precondition, so nothing is cleared first. 0085 (portal attendance, #133;
 * tests/db/rollback-0085.ts, idx 70) is newer, so ROLLBACK_0083 runs ROLLBACK_0085 first and
 * REAPPLY_0083 (= UP_0083 + UP_0085) re-applies it (0085 touches none of 0083's objects); DOWN_0083
 * and UP_0083 are 0083's own files only. ROLLBACK_0082 (tests/db/rollback-0082.ts) runs
 * ROLLBACK_0083 first and REAPPLY_0082 re-applies REAPPLY_0083 after UP_0082; REAPPLY_0079 uses
 * REAPPLY_0082 and ROLLBACK_0077 / REAPPLY_0077 use ROLLBACK_0079 / REAPPLY_0079, so every older
 * chain (ROLLBACK_0075, ROLLBACK_0073, ... ROLLBACK_0055) rolls 0083 and 0085 back first and
 * re-applies them last.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0085, UP_0085 } from "./rollback-0085";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0083 = readFileSync(path.join(DIR, "down", "0083_commission_kind_tiebreak.sql"), "utf8");
export const UP_0083 = readFileSync(path.join(DIR, "0083_commission_kind_tiebreak.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0085 (portal attendance), then 0083 (no precondition). */
export const ROLLBACK_0083 = `${ROLLBACK_0085}\n${DOWN_0083}`;
/** Back after ROLLBACK_0083: 0083, then 0085. */
export const REAPPLY_0083 = `${UP_0083}\n${UP_0085}`;

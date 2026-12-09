/**
 * Rolling back an older migration inside a test: 0083 (commission new/renewal tie-break, #290)
 * replaces app_commission_enrolment_kind (0055's), so it is rolled back first, as
 * `pnpm db:rollback` would (newest first). Journal idx 69, after 0082_makeup_credits; its down
 * script restores 0055's function verbatim (no migration between 0055 and 0083 redefines it) and
 * has no precondition, so nothing is cleared first. 0084 (price decisions with promotions, #111;
 * tests/db/rollback-0084.ts, idx 70), 0085 (portal attendance, #133; idx 71) and 0086
 * (availability, leave and room bookings, #76; idx 72) and 0087 (pay and waiting lists, #116;
 * idx 73) are newer: ROLLBACK_0083 runs ROLLBACK_0084 first (which runs ROLLBACK_0085, which runs
 * ROLLBACK_0086, which runs ROLLBACK_0087, first) and REAPPLY_0083 re-applies REAPPLY_0084
 * (= UP_0084 + UP_0085 + UP_0086 + UP_0087) after UP_0083 (0084 touches none of 0083's objects and 0083 none
 * of 0084's, so a test may still run DOWN_0083 / UP_0083 on their own).
 * ROLLBACK_0082 (tests/db/rollback-0082.ts) runs ROLLBACK_0083 first and REAPPLY_0082 re-applies
 * REAPPLY_0083 after UP_0082; REAPPLY_0079 uses REAPPLY_0082 and ROLLBACK_0077 / REAPPLY_0077 use
 * ROLLBACK_0079 / REAPPLY_0079, so every older chain (ROLLBACK_0075, ROLLBACK_0073, ...
 * ROLLBACK_0055) rolls 0087, 0086, 0085, 0084 and 0083 back first and re-applies them last.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0084, ROLLBACK_0084 } from "./rollback-0084";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0083 = readFileSync(path.join(DIR, "down", "0083_commission_kind_tiebreak.sql"), "utf8");
export const UP_0083 = readFileSync(path.join(DIR, "0083_commission_kind_tiebreak.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0084 (ROLLBACK_0084), then 0083 (no precondition). */
export const ROLLBACK_0083 = `${ROLLBACK_0084}\n${DOWN_0083}`;
/** Back after ROLLBACK_0083: 0083, then 0084, 0085 and 0086 (REAPPLY_0084). */
export const REAPPLY_0083 = `${UP_0083}\n${REAPPLY_0084}`;

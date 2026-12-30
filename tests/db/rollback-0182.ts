/**
 * Rolling back an older migration inside a test: 0182 (app_promotion_conditions_core without JIT, #653) is
 * journal idx 147, after 0181_owner_alert_renewal_end. 0183 (#162; tests/db/rollback-0183.ts) is newer:
 * ROLLBACK_0182 runs ROLLBACK_0183 first and REAPPLY_0182 re-applies it last; ROLLBACK_0181
 * (tests/db/rollback-0181.ts) runs ROLLBACK_0182 first and REAPPLY_0181 re-applies it last. Nothing to clear: one
 * function setting only, never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0183, ROLLBACK_0183 } from "./rollback-0183";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0182 = readFileSync(path.join(DIR, "down", "0182_promotion_conditions_jit_off.sql"), "utf8");
export const UP_0182 = readFileSync(path.join(DIR, "0182_promotion_conditions_jit_off.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0183 is newer: ROLLBACK_0183 first, then 0182's down script. */
export const ROLLBACK_0182 = `${ROLLBACK_0183}\n${DOWN_0182}`;
/** Back after ROLLBACK_0182: 0182, then 0183. */
export const REAPPLY_0182 = `${UP_0182}\n${REAPPLY_0183}`;

/**
 * Rolling back a migration older than 0064 inside a test: 0064 (commission reversal fix, #264 /
 * #152) redefines the accrual job and replaces commission_accrual_job_paid_before_check, so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses only
 * while a refund request's paid_before_vnd is above 0055's bound (none in the seed), so nothing is
 * cleared first. ROLLBACK_0061 (tests/db/rollback-0061.ts) runs it before 0061's down script, so
 * every older rollback chain rolls it back too. A test that re-applies UP_0061 to get back to the
 * state before re-applies UP_0064 after it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0064 = readFileSync(path.join(DIR, "down", "0064_commission_reversal_fix.sql"), "utf8");
export const UP_0064 = readFileSync(path.join(DIR, "0064_commission_reversal_fix.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0064 is the newest migration: its down script alone. */
export const ROLLBACK_0064 = DOWN_0064;

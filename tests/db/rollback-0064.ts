/**
 * Rolling back a migration older than 0064 inside a test: 0064 (commission reversal fix, #264 /
 * #152) redefines the accrual job and replaces commission_accrual_job_paid_before_check, so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses only
 * while a refund request's paid_before_vnd is above 0055's bound (none in the seed), so nothing is
 * cleared first. 0066 (commission statements, #153; tests/db/rollback-0066.ts) comes after it and
 * is rolled back before it, its audit entries cleared: ROLLBACK_0064 runs CLEAR_0066 and
 * ROLLBACK_0066 first. ROLLBACK_0063 (tests/db/rollback-0063.ts) runs ROLLBACK_0064 before 0063's
 * down script, and ROLLBACK_0061 runs ROLLBACK_0063, so every older rollback chain rolls back 0066,
 * then 0064. A test that re-applies UP_0063 (or older) to get back to the state before re-applies
 * UP_0064, then UP_0066, last.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { CLEAR_0066, ROLLBACK_0066 } from "./rollback-0066";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0064 = readFileSync(path.join(DIR, "down", "0064_commission_reversal_fix.sql"), "utf8");
export const UP_0064 = readFileSync(path.join(DIR, "0064_commission_reversal_fix.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0066 (entries cleared), then 0064. */
export const ROLLBACK_0064 = `${CLEAR_0066}\n${ROLLBACK_0066}\n${DOWN_0064}`;

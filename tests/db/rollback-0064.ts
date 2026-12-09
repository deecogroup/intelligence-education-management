/**
 * Rolling back a migration older than 0064 inside a test: 0064 (commission reversal fix, #264 /
 * #152) redefines the accrual job and replaces commission_accrual_job_paid_before_check, so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses only
 * while a refund request's paid_before_vnd is above 0055's bound (none in the seed), so nothing is
 * cleared first. ROLLBACK_0063 (tests/db/rollback-0063.ts) runs it before 0063's down script, and
 * ROLLBACK_0061 runs ROLLBACK_0063, so every older rollback chain rolls it back too. A test that
 * re-applies UP_0063 (or older) to get back to the state before re-applies UP_0064, then UP_0065, last. 0065 (renewal audit actions, #127) comes after it and is
 * rolled back before it: ROLLBACK_0064 runs ROLLBACK_0065 (tests/db/rollback-0065.ts) first.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0065 } from "./rollback-0065";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0064 = readFileSync(path.join(DIR, "down", "0064_commission_reversal_fix.sql"), "utf8");
export const UP_0064 = readFileSync(path.join(DIR, "0064_commission_reversal_fix.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0065 (renewal entries cleared), then 0064. */
export const ROLLBACK_0064 = `${ROLLBACK_0065}\n${DOWN_0064}`;

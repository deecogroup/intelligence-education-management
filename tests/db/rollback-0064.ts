/**
 * Rolling back a migration older than 0064 inside a test: 0064 (commission reversal fix, #264 /
 * #152) redefines the accrual job and replaces commission_accrual_job_paid_before_check, so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses only
 * while a refund request's paid_before_vnd is above 0055's bound (none in the seed), so nothing is
 * cleared first. 0067 (a student changes branch only by a transfer, #273; journal idx 60), 0068
 * (renewal audit actions, #127; idx 61), 0070 (finance report audit action, #270; idx 62), 0072
 * (commission statements, #153; idx 63), 0073 (stored overdue state, #257; idx 64), 0075 (sales targets, #150; idx 65) and 0077 (students report, #169; idx 66) are newer, so ROLLBACK_0064 runs ROLLBACK_0067 (tests/db/rollback-0067.ts: 0077, 0075, 0073, 0072, 0070, 0068, then 0067) first and REAPPLY_0064 re-applies REAPPLY_0067
 * (0067, 0068, 0070, 0072, 0073, 0075, then 0077) after UP_0064. ROLLBACK_0063 (tests/db/rollback-0063.ts) runs ROLLBACK_0064
 * before 0063's down script, and ROLLBACK_0061 runs ROLLBACK_0063, so every older rollback chain
 * rolls back 0077, 0075, 0073, 0072, 0070, 0068, 0067, then 0064. DOWN_0064 and UP_0064 are 0064's own files only.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0067, ROLLBACK_0067 } from "./rollback-0067";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0064 = readFileSync(path.join(DIR, "down", "0064_commission_reversal_fix.sql"), "utf8");
export const UP_0064 = readFileSync(path.join(DIR, "0064_commission_reversal_fix.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0077, 0075, 0073, 0072, 0070 and 0068 (entries cleared), 0067, then 0064. */
export const ROLLBACK_0064 = `${ROLLBACK_0067}\n${DOWN_0064}`;
/** Back after ROLLBACK_0064: 0064, 0067, 0068, 0070, 0072, 0073, 0075, then 0077. */
export const REAPPLY_0064 = `${UP_0064}\n${REAPPLY_0067}`;

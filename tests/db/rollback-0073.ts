/**
 * Rolling back a migration older than 0073 inside a test: 0073 (stored overdue state, #257)
 * replaces app_follow_up_overdue_sync (0050), app_tuition_ledger (0044) and
 * app_tuition_ledger_rows (0067) and changes the follow_up_task owner-role policies (0063), so it
 * is rolled back first, as `pnpm db:rollback` would (newest first). Journal idx 64, after 0072.
 * 0075 (sales targets, #150; tests/db/rollback-0075.ts, idx 65) and 0077 (students report, #169;
 * tests/db/rollback-0077.ts, idx 66) are newer, so ROLLBACK_0073 runs ROLLBACK_0075 (0077, then
 * 0075) first and REAPPLY_0073 re-applies REAPPLY_0075 (0075, then 0077) after UP_0073. ROLLBACK_0072
 * (tests/db/rollback-0072.ts) runs ROLLBACK_0073 first and REAPPLY_0072 re-applies REAPPLY_0073
 * last; ROLLBACK_0070 / REAPPLY_0070 and ROLLBACK_0068 / REAPPLY_0068 wrap those, so every older
 * chain does too. Its down script needs no clearing (the state is derived data; no audit action).
 * DOWN_0073 and UP_0073 are 0073's own files only: a test that runs them on their own runs
 * ROLLBACK_0075 before and REAPPLY_0075 after.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0075, ROLLBACK_0075 } from "./rollback-0075";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0073 = readFileSync(path.join(DIR, "down", "0073_overdue_state.sql"), "utf8");
export const UP_0073 = readFileSync(path.join(DIR, "0073_overdue_state.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0077 and 0075 (entries cleared, ROLLBACK_0075), then 0073. */
export const ROLLBACK_0073 = `${ROLLBACK_0075}\n${DOWN_0073}`;
/** Back after ROLLBACK_0073: 0073, then 0075 and 0077 (REAPPLY_0075). */
export const REAPPLY_0073 = `${UP_0073}\n${REAPPLY_0075}`;

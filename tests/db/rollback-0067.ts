/**
 * Rolling back a migration older than 0067 inside a test: 0067 (a student changes branch only by a
 * transfer, #273) replaces bodies of functions from 0044, 0053 and 0060 and adds a trigger on
 * `student` that refuses a direct branch change, so it is rolled back first, as `pnpm db:rollback`
 * would (newest first). Its down script has no precondition. Journal idx 60, after 0063 and 0064;
 * 0068 (renewal audit actions, #127; tests/db/rollback-0068.ts, idx 61), 0070 (finance report
 * audit action, #270; tests/db/rollback-0070.ts, idx 62), 0072 (commission statements, #153;
 * tests/db/rollback-0072.ts, idx 63), 0073 (stored overdue state, #257; tests/db/rollback-0073.ts,
 * idx 64), 0075 (sales targets, #150; tests/db/rollback-0075.ts, idx 65) and 0077 (students report, #169; tests/db/rollback-0077.ts, idx 66) are newer, so ROLLBACK_0067 runs
 * ROLLBACK_0068 (0077, 0075, 0073, 0072, 0070, then 0068) first and REAPPLY_0067 re-applies REAPPLY_0068 (0068, 0070, 0072, 0073, 0075, then 0077)
 * last.
 * tests/db/rollback-0064.ts folds these in (ROLLBACK_0064 runs ROLLBACK_0067 first, REAPPLY_0064
 * re-applies REAPPLY_0067 last), so every older chain (ROLLBACK_0063, ROLLBACK_0061, DOWN_0060 /
 * UP_0060, ROLLBACK_0059 and older) does too. DOWN_0067 and UP_0067 are 0067's own files only
 * (0068, 0070, 0072, 0073, 0075 and 0077 do not depend on them).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0068, ROLLBACK_0068 } from "./rollback-0068";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0067 = readFileSync(path.join(DIR, "down", "0067_student_branch_move.sql"), "utf8");
export const UP_0067 = readFileSync(path.join(DIR, "0067_student_branch_move.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0077, 0075, 0073, 0072, 0070 and 0068 (their entries cleared), then 0067. */
export const ROLLBACK_0067 = `${ROLLBACK_0068}\n${DOWN_0067}`;
/** Back after ROLLBACK_0067: 0067, 0068, 0070, 0072, 0073, 0075, then 0077. */
export const REAPPLY_0067 = `${UP_0067}\n${REAPPLY_0068}`;

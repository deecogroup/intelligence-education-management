/**
 * Rolling back a migration older than 0067 inside a test: 0067 (a student changes branch only by a
 * transfer, #273) replaces bodies of functions from 0044, 0053 and 0060 and adds a trigger on
 * `student` that refuses a direct branch change, so it is rolled back first, as `pnpm db:rollback`
 * would (newest first). Its down script has no precondition. Journal idx 60, after 0063 and 0064;
 * 0068 (renewal audit actions, #127; tests/db/rollback-0068.ts, idx 61), 0070 (finance report
 * audit action, #270; tests/db/rollback-0070.ts, idx 62) and 0071 (student_leaving, #169;
 * tests/db/rollback-0071.ts, idx 63) are newer, so ROLLBACK_0067 runs ROLLBACK_0068 (0071, 0070,
 * then 0068) first and REAPPLY_0067 re-applies REAPPLY_0068 (0068, 0070, then 0071) last.
 * tests/db/rollback-0064.ts folds both in (ROLLBACK_0064 runs ROLLBACK_0067 first, REAPPLY_0064
 * re-applies REAPPLY_0067 last), so every older chain (ROLLBACK_0063, ROLLBACK_0061, DOWN_0060 /
 * UP_0060, ROLLBACK_0059 and older) does too. DOWN_0067 and UP_0067 are 0067's own files only
 * (0068, 0070 and 0071 do not depend on them: 0068 and 0070 touch only the audit action list and category
 * function, 0071 adds its own table and trigger on `student`).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0068, ROLLBACK_0068 } from "./rollback-0068";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0067 = readFileSync(path.join(DIR, "down", "0067_student_branch_move.sql"), "utf8");
export const UP_0067 = readFileSync(path.join(DIR, "0067_student_branch_move.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0071, 0070 and 0068 (their entries cleared), then 0067. */
export const ROLLBACK_0067 = `${ROLLBACK_0068}\n${DOWN_0067}`;
/** Back after ROLLBACK_0067: 0067, 0068, 0070, then 0071. */
export const REAPPLY_0067 = `${UP_0067}\n${REAPPLY_0068}`;

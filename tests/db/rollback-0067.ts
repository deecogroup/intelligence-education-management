/**
 * Rolling back a migration older than 0067 inside a test: 0067 (a student changes branch only by a
 * transfer, #273) replaces bodies of functions from 0044, 0053 and 0060 and adds a trigger on
 * `student` that refuses a direct branch change, so it is rolled back first, as `pnpm db:rollback`
 * would (newest first). Its down script has no precondition. 0070 (finance report audit action,
 * #270; tests/db/rollback-0070.ts) is newer (journal idx 61): ROLLBACK_0067 runs ROLLBACK_0070
 * first and REAPPLY_0067 re-applies UP_0070 after UP_0067. tests/db/rollback-0064.ts folds both
 * in (ROLLBACK_0064 runs ROLLBACK_0067 first, REAPPLY_0064 re-applies REAPPLY_0067 last), so every
 * older chain (ROLLBACK_0063, ROLLBACK_0061, DOWN_0060 / UP_0060, ROLLBACK_0059 and older) does
 * too. DOWN_0067 and UP_0067 are 0067's own files only.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0070, UP_0070 } from "./rollback-0070";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0067 = readFileSync(path.join(DIR, "down", "0067_student_branch_move.sql"), "utf8");
export const UP_0067 = readFileSync(path.join(DIR, "0067_student_branch_move.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0070 (entries cleared), then 0067. */
export const ROLLBACK_0067 = `${ROLLBACK_0070}\n${DOWN_0067}`;
/** Back after ROLLBACK_0067: 0067, then 0070. */
export const REAPPLY_0067 = `${UP_0067}\n${UP_0070}`;

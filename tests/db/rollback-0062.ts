/**
 * Rolling back a migration older than 0062 inside a test: 0062 (a student changes branch only by a
 * transfer, #273) replaces bodies of functions from 0044, 0053 and 0060 and adds a trigger on
 * `student` that refuses a direct branch change, so it is rolled back first, as `pnpm db:rollback`
 * would (newest first). Its down script has no precondition. It is the newest migration:
 * tests/db/rollback-0061.ts folds it in (ROLLBACK_0061 runs DOWN_0062 first, REAPPLY_0061 re-applies
 * UP_0062 last), and so DOWN_0060 / UP_0060 and ROLLBACK_0059 do too.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0062 = readFileSync(path.join(DIR, "down", "0062_student_branch_move.sql"), "utf8");
export const UP_0062 = readFileSync(path.join(DIR, "0062_student_branch_move.sql"), "utf8").replaceAll("--> statement-breakpoint", "");

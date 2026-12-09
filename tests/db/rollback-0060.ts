/**
 * Rolling back a migration older than 0060 inside a test: 0060 (students who left a branch, #167
 * QA) adds a row policy that calls app_can_read_finance (0052), so it is rolled back first, as
 * `pnpm db:rollback` would (newest first). Its down script has no precondition.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0060 = readFileSync(path.join(DIR, "down", "0060_student_former_branch.sql"), "utf8");
export const UP_0060 = readFileSync(path.join(DIR, "0060_student_former_branch.sql"), "utf8").replaceAll("--> statement-breakpoint", "");

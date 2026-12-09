/**
 * Rolling back a migration older than 0060 inside a test: 0060 (students who left a branch, #167
 * QA) adds a row policy that calls app_can_read_finance (0052), so it is rolled back first, as
 * `pnpm db:rollback` would (newest first). Its down script has no precondition. 0062 (a student
 * changes branch only by a transfer, #273) comes after it and replaces its trigger function, so
 * DOWN_0060 runs DOWN_0062 (tests/db/rollback-0062.ts) first, and UP_0060 re-applies UP_0062
 * after it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { DOWN_0062, UP_0062 } from "./rollback-0062";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

/** Newest first: 0062, then 0060. */
export const DOWN_0060 = `${DOWN_0062}\n${readFileSync(path.join(DIR, "down", "0060_student_former_branch.sql"), "utf8")}`;
/**
 * 0060 alone, for a test that re-applies it over migrations it rolled back without their newer
 * dependants (tests/db/message-worker.test.ts skips 0052 and 0053, which 0062 needs).
 */
export const UP_0060_ALONE = readFileSync(path.join(DIR, "0060_student_former_branch.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0060, then 0062 again. */
export const UP_0060 = `${UP_0060_ALONE}\n${UP_0062}`;

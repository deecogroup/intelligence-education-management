/**
 * Rolling back a migration older than 0060 inside a test: 0060 (students who left a branch, #167
 * QA) adds a row policy that calls app_can_read_finance (0052), so it is rolled back first, as
 * `pnpm db:rollback` would (newest first). Its down script has no precondition. The newer
 * migrations go first: DOWN_0060 runs ROLLBACK_0061 (tests/db/rollback-0061.ts: 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064,
 * 0063, then 0061 with its lead.assigned entries cleared), and UP_0060 re-applies 0061, 0063, 0064,
 * 0067, 0068, 0070, 0072, 0073, 0075 and 0077 after 0060.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0061, ROLLBACK_0061 } from "./rollback-0061";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

/** Newest first: 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, 0063, 0061, then 0060. */
export const DOWN_0060 = `${ROLLBACK_0061}\n${readFileSync(path.join(DIR, "down", "0060_student_former_branch.sql"), "utf8")}`;
/**
 * 0060 alone, for a test that re-applies it over migrations it rolled back without their newer
 * dependants (tests/db/message-worker.test.ts skips 0052 and 0053, which 0067 needs; it re-applies 0068, 0070, 0072, 0073, 0075 and 0077 itself).
 */
export const UP_0060_ALONE = readFileSync(path.join(DIR, "0060_student_former_branch.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0060, then 0061, 0063, 0064, 0067, 0068, 0070, 0072, 0073, 0075 and 0077 again. */
export const UP_0060 = `${UP_0060_ALONE}\n${REAPPLY_0061}`;

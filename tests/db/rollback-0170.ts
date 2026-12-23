/**
 * Rolling back an older migration inside a test: 0170 (limits on heavy requests per user, #575) is the
 * newest migration (journal idx 135, after 0169_pay_statement_line_version, #317), so every older chain
 * rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0169
 * (tests/db/rollback-0169.ts) runs ROLLBACK_0170 first and REAPPLY_0169 (= UP_0169 + REAPPLY_0170)
 * re-applies it last. Its down script refuses while a `request.rate_limited` audit entry exists, so
 * CLEAR_0170 removes them first (owner role, inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0170 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action = 'request.rate_limited';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0170 = readFileSync(path.join(DIR, "down", "0170_user_request_limit.sql"), "utf8");
export const UP_0170 = readFileSync(path.join(DIR, "0170_user_request_limit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0170 is the newest migration: its rows cleared, then its down script. */
export const ROLLBACK_0170 = `${CLEAR_0170}\n${DOWN_0170}`;
/** Back after ROLLBACK_0170. */
export const REAPPLY_0170 = UP_0170;

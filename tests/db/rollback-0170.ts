/**
 * Rolling back an older migration inside a test: 0170 (limits on heavy requests per user, #575) is
 * journal idx 135, after 0169_pay_statement_line_version (#317). 0171 (receipt PDFs per family sign-in,
 * #591; tests/db/rollback-0171.ts) is newer: ROLLBACK_0170 runs ROLLBACK_0171 first and REAPPLY_0170
 * (= UP_0170 + REAPPLY_0171) re-applies it last, so every older chain does too: ROLLBACK_0169
 * (tests/db/rollback-0169.ts) runs ROLLBACK_0170 first and REAPPLY_0169 (= UP_0169 + REAPPLY_0170)
 * re-applies it last. Its down script refuses while a `request.rate_limited` audit entry exists, so
 * CLEAR_0170 removes them first (owner role, inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0171, ROLLBACK_0171 } from "./rollback-0171";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0170 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action = 'request.rate_limited';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0170 = readFileSync(path.join(DIR, "down", "0170_user_request_limit.sql"), "utf8");
export const UP_0170 = readFileSync(path.join(DIR, "0170_user_request_limit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0171 is newer: ROLLBACK_0171 first, then 0170's rows cleared and its down script. */
export const ROLLBACK_0170 = `${ROLLBACK_0171}\n${CLEAR_0170}\n${DOWN_0170}`;
/** Back after ROLLBACK_0170: 0170, then 0171. */
export const REAPPLY_0170 = `${UP_0170}\n${REAPPLY_0171}`;

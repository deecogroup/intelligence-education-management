/**
 * Rolling back an older migration inside a test: 0092 (class.clash_overridden, #100) is journal
 * idx 76, after 0090_room_bookings. 0093 (pay statement build, #142; tests/db/rollback-0093.ts,
 * idx 77) is newer and rebuilds the audit action list on top of 0092's, so ROLLBACK_0092 runs
 * ROLLBACK_0093 first (which runs ROLLBACK_0094, trial lessons #154, idx 78, first) and
 * REAPPLY_0092 (= UP_0092 + REAPPLY_0093, which ends with REAPPLY_0094) re-applies them last (DOWN_0092 and
 * UP_0092 are 0092's own files only). Every older chain rolls 0092 back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0090 (tests/db/rollback-0090.ts) runs
 * ROLLBACK_0092 first and REAPPLY_0090 re-applies REAPPLY_0092 last; every older chain goes through
 * ROLLBACK_0090 / REAPPLY_0090. 0092 only sets the audit action list (0090's plus
 * class.clash_overridden; the category function stays 0089's); its down script restores 0090's
 * list verbatim and refuses while a class.clash_overridden entry exists, so CLEAR_0092 removes them
 * first (owner role, inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0093, ROLLBACK_0093 } from "./rollback-0093";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0092 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action = 'class.clash_overridden';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0092 = readFileSync(path.join(DIR, "down", "0092_class_clash_override.sql"), "utf8");
export const UP_0092 = readFileSync(path.join(DIR, "0092_class_clash_override.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0093 (ROLLBACK_0093), then 0092's audit entries cleared, then its down script. */
export const ROLLBACK_0092 = `${ROLLBACK_0093}\n${CLEAR_0092}\n${DOWN_0092}`;
/** Back after ROLLBACK_0092 (the cleared entries stay gone; the test's transaction is rolled back): 0092, then 0093. */
export const REAPPLY_0092 = `${UP_0092}\n${REAPPLY_0093}`;

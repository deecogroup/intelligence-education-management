/**
 * Rolling back an older migration inside a test: 0114 (staff password reset, #179, ADR 0004 §9;
 * journal idx 88, after 0112_staff_message; 0113 is held by another branch, and whichever of the
 * two merges second re-chains) is the newest migration, so every older chain rolls it back first,
 * as `pnpm db:rollback` would (newest first): ROLLBACK_0112 (tests/db/rollback-0112.ts) runs
 * ROLLBACK_0114 first and REAPPLY_0112 (= UP_0112 + REAPPLY_0114) re-applies it last, and every
 * older chain goes through them. Its down script refuses while audit_log holds a password reset
 * entry, so CLEAR_0114 removes those first (owner role, inside the test's rolled-back
 * transaction); its two tables are dropped with their rows.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0114 = ["auth.password_reset_requested", "auth.password_reset"] as const;
export const CLEAR_0114 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0114.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0114 = readFileSync(path.join(DIR, "down", "0114_password_reset.sql"), "utf8");
export const UP_0114 = readFileSync(path.join(DIR, "0114_password_reset.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0114 is the newest migration: its audit entries cleared, then its down script. */
export const ROLLBACK_0114 = `${CLEAR_0114}\n${DOWN_0114}`;
/** Back after ROLLBACK_0114 (the cleared entries stay gone; the test's transaction is rolled back). */
export const REAPPLY_0114 = UP_0114;

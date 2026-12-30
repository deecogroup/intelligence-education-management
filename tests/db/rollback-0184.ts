/**
 * Rolling back an older migration inside a test: 0184 (reserved subdomain `mail`) is the newest migration
 * (journal idx 149, after 0183_owner_weekly_summary), so every older chain rolls it back first:
 * ROLLBACK_0183 (tests/db/rollback-0183.ts) runs ROLLBACK_0184 first and REAPPLY_0183 re-applies it last.
 * Never refuses. Deferred constraint checks run first: the down script alters tenant_domain.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0184 = readFileSync(path.join(DIR, "down", "0184_reserve_mail_subdomain.sql"), "utf8");
export const UP_0184 = readFileSync(path.join(DIR, "0184_reserve_mail_subdomain.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0184 is the newest migration: its down script alone. */
export const ROLLBACK_0184 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0184}`;
/** Back after ROLLBACK_0184. */
export const REAPPLY_0184 = UP_0184;

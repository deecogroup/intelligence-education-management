/**
 * Rolling back an older migration inside a test: 0185 (`platform` is no actor, #185) is the newest migration
 * (journal idx 150, after 0184_reserve_mail_subdomain), so every older chain rolls it back first:
 * ROLLBACK_0184 (tests/db/rollback-0184.ts) runs ROLLBACK_0185 first and REAPPLY_0184 re-applies it last.
 * Never refuses. Deferred constraint checks run first: the down scripts alter tables.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0185 = readFileSync(path.join(DIR, "down", "0185_platform_actor_closed.sql"), "utf8");
export const UP_0185 = readFileSync(path.join(DIR, "0185_platform_actor_closed.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0185 is the newest migration: its down script alone. */
export const ROLLBACK_0185 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0185}`;
/** Back after ROLLBACK_0185. */
export const REAPPLY_0185 = UP_0185;

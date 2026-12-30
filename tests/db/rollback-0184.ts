/**
 * Rolling back an older migration inside a test: 0184 (reserved subdomain `mail`) is journal idx 149,
 * after 0183_owner_weekly_summary. 0185 (tests/db/rollback-0185.ts) is newer: ROLLBACK_0184 runs
 * ROLLBACK_0185 first and REAPPLY_0184 re-applies it last. ROLLBACK_0183 (tests/db/rollback-0183.ts)
 * runs ROLLBACK_0184 first. Deferred constraint checks run first: the down script alters tenant_domain.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0185, ROLLBACK_0185 } from "./rollback-0185";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0184 = readFileSync(path.join(DIR, "down", "0184_reserve_mail_subdomain.sql"), "utf8");
export const UP_0184 = readFileSync(path.join(DIR, "0184_reserve_mail_subdomain.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0185 is newer: ROLLBACK_0185 first, then 0184's down script. */
export const ROLLBACK_0184 = `${ROLLBACK_0185}\nSET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0184}`;
/** Back after ROLLBACK_0184: 0184, then 0185. */
export const REAPPLY_0184 = `${UP_0184}\n${REAPPLY_0185}`;

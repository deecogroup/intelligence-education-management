/**
 * Rolling back an older migration inside a test: 0185 (`platform` is no actor, #185) is journal idx 150,
 * after 0184_reserve_mail_subdomain. 0186 (tests/db/rollback-0186.ts) is newer: ROLLBACK_0185 runs ROLLBACK_0186
 * first and REAPPLY_0185 re-applies it last. ROLLBACK_0184 (tests/db/rollback-0184.ts) runs ROLLBACK_0185 first
 * and REAPPLY_0184 re-applies it last.
 * Never refuses. Deferred constraint checks run first (in ROLLBACK_0186): the down scripts alter tables.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0186, ROLLBACK_0186 } from "./rollback-0186";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0185 = readFileSync(path.join(DIR, "down", "0185_platform_actor_closed.sql"), "utf8");
export const UP_0185 = readFileSync(path.join(DIR, "0185_platform_actor_closed.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0186 is newer: ROLLBACK_0186 first, then 0185's down script. */
export const ROLLBACK_0185 = `${ROLLBACK_0186}\n${DOWN_0185}`;
/** Back after ROLLBACK_0185: 0185, then 0186. */
export const REAPPLY_0185 = `${UP_0185}\n${REAPPLY_0186}`;

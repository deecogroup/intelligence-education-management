/**
 * Rolling back an older migration inside a test: 0186 (incoming Zalo messages, #135) is journal idx 151,
 * after 0185_platform_actor_closed. 0187 (tests/db/rollback-0187.ts) is newer: ROLLBACK_0186 runs ROLLBACK_0187
 * first and REAPPLY_0186 re-applies it last. ROLLBACK_0185 (tests/db/rollback-0185.ts) runs ROLLBACK_0186 first
 * and REAPPLY_0185 re-applies it last.
 * Deferred constraint checks run first (in ROLLBACK_0187): the down scripts alter audit_log and guardian. Nothing
 * to clear: the seed writes no audit entry with the new actions; its links go with the table.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0187, ROLLBACK_0187 } from "./rollback-0187";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0186 = readFileSync(path.join(DIR, "down", "0186_inbound_zalo.sql"), "utf8");
export const UP_0186 = readFileSync(path.join(DIR, "0186_inbound_zalo.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0187 is newer: ROLLBACK_0187 first, then 0186's down script. */
export const ROLLBACK_0186 = `${ROLLBACK_0187}\n${DOWN_0186}`;
/** Back after ROLLBACK_0186: 0186, then 0187. */
export const REAPPLY_0186 = `${UP_0186}\n${REAPPLY_0187}`;

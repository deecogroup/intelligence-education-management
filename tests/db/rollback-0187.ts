/**
 * Rolling back an older migration inside a test: 0187 (linking families to Zalo, #137) is journal idx 152, after
 * 0186_inbound_zalo. 0188 (tests/db/rollback-0188.ts) is newer: ROLLBACK_0187 runs ROLLBACK_0188 first and
 * REAPPLY_0187 re-applies it last. ROLLBACK_0186 (tests/db/rollback-0186.ts) runs ROLLBACK_0187 first and
 * REAPPLY_0186 re-applies it last.
 * Deferred constraint checks run first: the down script alters audit_log, message and guardian. Nothing to
 * clear: the seed writes no audit entry, message, template or setting with the new values; its code goes with the
 * table. Once a test or the seed commits one, clear it here as rollback-0135.ts does.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0188, ROLLBACK_0188 } from "./rollback-0188";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0187 = readFileSync(path.join(DIR, "down", "0187_zalo_linking.sql"), "utf8");
export const UP_0187 = readFileSync(path.join(DIR, "0187_zalo_linking.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0188 is newer: ROLLBACK_0188 first (it also runs the deferred checks), then 0187's down script. */
export const ROLLBACK_0187 = `${ROLLBACK_0188}\n${DOWN_0187}`;
/** Back after ROLLBACK_0187: 0187, then 0188. */
export const REAPPLY_0187 = `${UP_0187}\n${REAPPLY_0188}`;

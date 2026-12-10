/**
 * Rolling back an older migration inside a test: 0119 (portal payments, #132: the portal tuition
 * readers gain the overdue figures and receipt ids, app_portal_receipt_detail and
 * app_portal_tuition_visible; no table or audit change) is the newest migration (journal
 * idx 94, after 0118_staff_invitations, #77), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0118 (tests/db/rollback-0118.ts) runs
 * ROLLBACK_0119 first and REAPPLY_0118 (= UP_0118 + REAPPLY_0119) re-applies it last, and every
 * older chain goes through them. Its down script refuses nothing, so there is nothing to clear.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0119 = readFileSync(path.join(DIR, "down", "0119_portal_payments.sql"), "utf8");
export const UP_0119 = readFileSync(path.join(DIR, "0119_portal_payments.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0119 is the newest migration: its down script. */
export const ROLLBACK_0119 = DOWN_0119;
/** Back after ROLLBACK_0119. */
export const REAPPLY_0119 = UP_0119;

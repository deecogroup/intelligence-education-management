/**
 * Rolling back an older migration inside a test: 0117 (closure re-plan, #102: class_session.clash_flagged_at,
 * the partial unique index class_session_tenant_class_starts_key without cancelled sessions, the
 * schedule_change reason `closure_removed`, and the holiday.sessions_replanned /
 * holiday.sessions_restored / class_session.flag_cleared audit actions; journal idx 92, after
 * 0116_class_assessments, #173). 0118 (staff invitations, #77; tests/db/rollback-0118.ts) is newer,
 * so ROLLBACK_0117 runs ROLLBACK_0118 first and REAPPLY_0117 (= UP_0117 + REAPPLY_0118) re-applies
 * it last. Every older chain rolls 0117 back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0116 (tests/db/rollback-0116.ts) runs
 * ROLLBACK_0117 first and REAPPLY_0116 (= UP_0116 + REAPPLY_0117) re-applies it last, and every
 * older chain (ROLLBACK_0115, ROLLBACK_0114, ...) goes through them. Its down script refuses while
 * those entries, `closure_removed` rows, flagged sessions or two sessions of a class at one start
 * exist, so CLEAR_0117 removes them first (owner role, inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0118, ROLLBACK_0118 } from "./rollback-0118";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0117 = ["holiday.sessions_replanned", "holiday.sessions_restored", "class_session.flag_cleared"] as const;
export const CLEAR_0117 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0117.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE schedule_change NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM schedule_change WHERE reason_code = 'closure_removed';`,
  `ALTER TABLE schedule_change FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE class_session NO FORCE ROW LEVEL SECURITY;`,
  `UPDATE class_session SET clash_flagged_at = NULL WHERE clash_flagged_at IS NOT NULL;`,
  // A put-back session next to its cancelled original: the cancelled one goes (it has no attendance).
  `DELETE FROM class_session c WHERE c.status = 'cancelled' AND EXISTS (
     SELECT 1 FROM class_session o WHERE o.tenant_id = c.tenant_id AND o.class_id = c.class_id
        AND o.starts_at = c.starts_at AND o.id <> c.id AND o.status <> 'cancelled');`,
  `ALTER TABLE class_session FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0117 = readFileSync(path.join(DIR, "down", "0117_closure_replan.sql"), "utf8");
export const UP_0117 = readFileSync(path.join(DIR, "0117_closure_replan.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0118 (ROLLBACK_0118), then 0117's entries, rows, flags and doubled starts cleared, then its down script. */
export const ROLLBACK_0117 = `${ROLLBACK_0118}\n${CLEAR_0117}\n${DOWN_0117}`;
/** Back after ROLLBACK_0117: 0117, then 0118 (what was cleared stays gone; the test's transaction is rolled back). */
export const REAPPLY_0117 = `${UP_0117}\n${REAPPLY_0118}`;

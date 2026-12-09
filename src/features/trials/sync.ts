// The attendance save's hook for trial lessons (issue #154 AC4; architecture.md §4 "Migrated:
// trial lessons"). Slice B's saveAttendance calls it in the save's savepoint, after the make-up
// marks, when the center uses the trial stages. The teacher who saves neither reads nor writes
// leads, so a narrow definer does the move: app_trial_sync_done moves a lead in stage `trial`
// to `trial_done` when its trial place is marked present or late, and writes the history row.
// Idempotent; errors propagate (the save rolls back).
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit/write";

type SyncDbRow = { student_id: string; branch_id: string; class_enrolment_id: string; event_id: string };

export async function syncTrialDone(
  tx: Tx,
  session: { sessionId: string; classId: string; branchId: string },
  request?: AuditRequest,
): Promise<{ studentId: string; eventId: string; placeId: string }[]> {
  const raw = (await tx.execute(
    sql`select student_id::text as student_id, branch_id::text as branch_id, class_enrolment_id::text as class_enrolment_id, event_id::text as event_id
          from app_trial_sync_done(${session.sessionId}::uuid)`,
  )) as unknown as SyncDbRow[];
  for (const r of raw) {
    await writeAudit(tx, {
      action: "lead.moved",
      entityType: "student",
      entityId: r.student_id,
      branchId: r.branch_id,
      metadata: {
        eventId: r.event_id,
        fromStage: "trial",
        toStage: "trial_done",
        lostReason: null,
        automatic: true,
        memoSet: false,
        followUpChanged: false,
        trialPlaceId: r.class_enrolment_id,
      },
      request,
    });
  }
  return raw.map((r) => ({ studentId: r.student_id, eventId: r.event_id, placeId: r.class_enrolment_id }));
}

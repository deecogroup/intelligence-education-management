// The sales follow-up for a trial lesson the center cancelled (#399, owner decision of 2026-12-25,
// defaults row 412; architecture.md section 4 "Migrated: session guests and class change notices"). Slice C
// calls it from settleSessionGuests with the leads whose trial place the database just released.
// - The follow-up is the lead's own next contact date (`lead.next_follow_up_date`), the one sales
//   already work from on the leads page; no `follow_up_task` row, which is about an enrolment, and a
//   lead has none. One date per lead, so several lessons in one save, or a repeat, never add a second.
// - Due today (tenant calendar). A date that is already due (today or earlier) stays; a later one is
//   brought forward.
// - The assignee is the lead's salesperson; a lead without one stays in the unassigned list. The
//   stage never changes, and nothing is sent to the family.
// - Leads that are enrolled or lost are left alone. Under the caller's own row security: a lead of a
//   branch they do not hold is not touched.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { CLOSED_LEAD_STAGES } from "@/features/leads/types";
import type { PermissionContext } from "@/lib/permissions/map";
import { getTenantSetting } from "@/lib/settings/read";

/** Student id -> the new follow-up date, for the leads this call changed. */
export async function onTrialsReleased(tx: Tx, ctx: PermissionContext, studentIds: readonly string[]): Promise<Map<string, string>> {
  if (studentIds.length === 0 || !(await getTenantSetting(tx, "leads.trial_cancelled_follow_up"))) return new Map();
  const list = (values: readonly string[]) =>
    sql.join(
      values.map((v) => sql`${v}`),
      sql`, `,
    );
  // Locked in student order, so two saves releasing the same leads queue instead of deadlocking.
  const rows = (await tx.execute(sql`
    with due as (
      select l.tenant_id, l.student_id, (now() at time zone t.time_zone)::date as today
        from lead l
        join tenant t on t.id = l.tenant_id
       where l.tenant_id = ${ctx.tenantId} and l.student_id = any (array[${list(studentIds)}]::uuid[])
         and l.stage not in (${list(CLOSED_LEAD_STAGES)})
       order by l.student_id
         for update of l
    )
    update lead l set next_follow_up_date = due.today, version = l.version + 1
      from due
     where l.tenant_id = due.tenant_id and l.student_id = due.student_id
       and (l.next_follow_up_date is null or l.next_follow_up_date > due.today)
    returning l.student_id::text as "studentId", l.next_follow_up_date::text as "dueOn"`)) as unknown as { studentId: string; dueOn: string }[];
  return new Map(rows.map((r) => [r.studentId, r.dueOn]));
}

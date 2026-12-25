// One-day guests of a session (#399 item 1; docs/specs/architecture.md section 4 "Migrated: session
// guests and class change notices"; defaults rows 316, 412, 413): students on a booked make-up and
// leads on a trial lesson. When the session is cancelled, moved to another local day, or replaced by
// a regeneration of the class's timetable, their bookings are undone by the database in the same
// transaction (class_session_makeup_release, 0132; class_session_trial_release, 0168). This file
// names them for the staff, before (the confirm dialog) and after (the result); no message is sent
// to them, staff call the family.
// - Read under the caller's own row security, by those who may change the class (owner, branch
//   manager, sales of the branch); the callers authorize `write classes` first. Never in a log or an
//   audit entry: names are for the screen only.
// - A trial place is for a day of the class, not for a session: it stays (`kept`) while the class
//   has another session that day that is not cancelled. The family may still expect the time that
//   goes, so staff see the name.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { writeAuditMany, type AuditRequest, type TrialReleaseCause } from "@/lib/audit";
import { onTrialsReleased } from "@/features/trials/released";
import type { PermissionContext } from "@/lib/permissions/map";
import type { SessionGuest } from "./session-guests-types";

export type { SessionGuest } from "./session-guests-types";

/** The sessions the save takes away from their day: one session, or every session of a class (regeneration). */
export type GuestScope = { sessionIds: readonly string[] } | { classId: string };

type GuestRow = Omit<SessionGuest, "startsAt"> & { startsMs: number };

const uuids = (ids: readonly string[]) =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

/**
 * Who loses (or, a trial with another session that day, keeps) a one-day place when the sessions of
 * `scope` are cancelled, leave their day or are deleted. In one statement; by start, then name.
 * Marked places are never listed (their session cannot be changed).
 */
export async function listSessionGuests(tx: Tx, ctx: PermissionContext, scope: GuestScope): Promise<SessionGuest[]> {
  if ("sessionIds" in scope && scope.sessionIds.length === 0) return [];
  const rows = (await tx.execute(sql`
    with s as (
      select cs.id, cs.class_id, cs.sequence_no, cs.starts_at, (cs.starts_at at time zone t.time_zone)::date as day
        from class_session cs
        join tenant t on t.id = cs.tenant_id
       where cs.tenant_id = ${ctx.tenantId} and cs.status <> 'cancelled'
         and ${"classId" in scope ? sql`cs.class_id = ${scope.classId}::uuid` : sql`cs.id = any (${uuids(scope.sessionIds)})`}
    ), g as (
      select 'makeup' as kind, mc.student_id, mc.enrolment_id, mc.id as credit_id, p.id as place_id, s.id as session_id,
             'released' as outcome
        from s
        join makeup_credit mc on mc.tenant_id = ${ctx.tenantId} and mc.scheduled_class_session_id = s.id and mc.status = 'scheduled'
        left join class_enrolment p
          on p.tenant_id = mc.tenant_id and p.makeup_credit_id = mc.id and p.class_id = s.class_id and p.joined_on = s.day
      union all
      -- One row per trial place: two sessions of one day in the scope share it (the earlier one names it).
      select distinct on (ce.id) 'trial', ce.student_id, null::uuid, null::uuid, ce.id, s.id,
             case when exists (
               select 1 from class_session o
                join tenant t on t.id = o.tenant_id
                where o.tenant_id = ${ctx.tenantId} and o.class_id = s.class_id and o.status <> 'cancelled'
                  and (o.starts_at at time zone t.time_zone)::date = s.day
                  and not exists (select 1 from s s2 where s2.id = o.id)) then 'kept' else 'released' end
        from s
        join class_enrolment ce
          on ce.tenant_id = ${ctx.tenantId} and ce.class_id = s.class_id and ce.tag = 'trial' and ce.joined_on = s.day
         and not exists (select 1 from attendance a where a.tenant_id = ce.tenant_id and a.class_enrolment_id = ce.id)
    )
    select g.kind, g.outcome, g.student_id::text as "studentId", st.full_name as "studentName",
           g.enrolment_id::text as "enrolmentId", g.credit_id::text as "creditId", g.place_id::text as "placeId",
           s.id::text as "classSessionId", s.class_id::text as "classId", s.sequence_no::int as "sequenceNo", s.day::text as day,
           (extract(epoch from s.starts_at) * 1000)::float8 as "startsMs"
      from g
      join s on s.id = g.session_id
      join student st on st.tenant_id = ${ctx.tenantId} and st.id = g.student_id
     order by s.starts_at, g.kind, st.full_name, g.student_id`)) as unknown as GuestRow[];
  return rows.map(({ startsMs, ...r }) => ({ ...r, startsAt: new Date(startsMs).toISOString() }));
}

/**
 * After the write, in its savepoint: the guests as they ended up (the database decides: a place that
 * is gone was released), and one `trial.cancelled` entry per released trial, so the lead's history
 * says where the booking went. Make-ups: the credit's own state says it (as since #126).
 * A released trial also puts its lead on sales' follow-up list for today (slice D, defaults row 412).
 */
export async function settleSessionGuests(
  sp: Tx,
  w: { ctx: PermissionContext; request?: AuditRequest },
  before: readonly SessionGuest[],
  branchId: (guest: SessionGuest) => string,
  cause: TrialReleaseCause,
): Promise<SessionGuest[]> {
  const trials = before.filter((g) => g.kind === "trial" && g.placeId);
  if (trials.length === 0) return [...before];
  const left = (await sp.execute(
    sql`select id::text as id from class_enrolment where tenant_id = ${w.ctx.tenantId} and id = any (${uuids(trials.map((g) => g.placeId!))})`,
  )) as unknown as { id: string }[];
  const still = new Set(left.map((r) => r.id));
  const after = before.map((g): SessionGuest => (g.kind === "trial" ? { ...g, outcome: still.has(g.placeId!) ? "kept" : "released" } : g));
  const released = after.filter((g) => g.kind === "trial" && g.outcome === "released");
  const dueDates = await onTrialsReleased(sp, w.ctx, [...new Set(released.map((g) => g.studentId))]);
  await writeAuditMany(
    sp,
    released.map((g) => {
      const dueOn = dueDates.get(g.studentId);
      return {
        action: "trial.cancelled" as const,
        entityType: "class_enrolment" as const,
        entityId: g.placeId!,
        branchId: branchId(g),
        metadata: { classId: g.classId, studentId: g.studentId, trialOn: g.day, startsAt: g.startsAt, cause, ...(dueOn ? { dueOn } : {}) },
        request: w.request,
      };
    }),
  );
  return after;
}

// Make-up credits on the student profile and manager exceptions (issue #125, slice B). Contract:
// architecture.md §4 "Migrated: make-up credits from attendance". Rules:
// - Who (permission map `makeup_credits`, roles.md): the owner, branch managers, accountants and
//   sales of the branch read the credits; the reason of an exception only the owner and branch
//   managers; only they grant an exception. HR and teachers: 403 (audited by the entry point).
//   A student of another branch or center is `not_found` (row security hides it).
// - Credits are never created here for an excused absence: app_makeup_credit_sync_marks does it
//   when attendance is saved (src/features/makeup-credits/sync.ts). This file only reads, and
//   grants an exception for an `absent` mark (never an excused one: that earns an excused credit).
// - The reason text of an exception stays on the credit; the audit entry says only that one was set.
import { and, eq, sql } from "drizzle-orm";
import { student, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, can, type PermissionContext } from "@/lib/permissions/map";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { grantExceptionSchema, normalizeReason } from "./schemas";
import {
  EXCEPTION_REASON_MAX,
  GRANTABLE_DAYS,
  GRANTABLE_LIMIT,
  type GrantableMark,
  type HeldCount,
  type MakeupCreditRow,
  type MakeupCreditsView,
  type SessionsLeft,
  type WithheldRow,
} from "./types";

export type MakeupDeps = { tx: Tx; request?: AuditRequest };

const entity = (id?: string) => ({ entity: { type: "student" as const, id } });

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const uuidArray = (values: readonly string[]) => sql`array[${sql.join(values.map((v) => sql`${v}`), sql`, `)}]::uuid[]`;
const iso = (v: string | Date | null): string | null => (v === null ? null : new Date(v).toISOString());

type CreditDb = {
  id: string;
  version: number;
  enrolment_id: string;
  course_name: string;
  kind: MakeupCreditRow["kind"];
  status: MakeupCreditRow["status"];
  missed_on: string;
  class_name: string;
  class_code: string;
  valid_until: string | null;
  scheduled_on: string | null;
  scheduled_kind: "session" | "separate" | null;
  scheduled_starts_ms: number | null;
  scheduled_ends_ms: number | null;
  scheduled_class: string | null;
  scheduled_room: string | null;
  scheduled_upcoming: boolean | null;
  used_at: string | Date | null;
  expired_at: string | Date | null;
  cancelled_at: string | Date | null;
  cancelled_on: string | null;
  exception_reason: string | null;
  granted_by_name: string | null;
};

type WithheldDb = {
  enrolment_id: string;
  course_name: string;
  missed_on: string;
  class_name: string;
  reason: WithheldRow["reason"];
  held_count: number | null;
  max_held: number | null;
  decided_at: string | Date;
};

type GrantableDb = { attendance_id: string; enrolment_id: string; course_name: string; missed_on: string; class_name: string };

/**
 * A student's make-up credits for the profile (AC2, AC5), or null when the caller may not see
 * the student (404). The exception reason is read only by the owner and branch managers.
 */
export async function listMakeupCredits(tx: Tx, ctx: PermissionContext, studentId: string): Promise<MakeupCreditsView | null> {
  authorize(ctx, "read", "makeup_credits", null, entity(studentId));
  const [s] = await tx
    .select({ id: student.id, branchId: student.branchId })
    .from(student)
    .where(and(eq(student.tenantId, ctx.tenantId), eq(student.id, studentId)));
  if (!s) return null;
  authorize(ctx, "read", "makeup_credits", s.branchId, entity(s.id));
  const tz = await tenantTimeZone(tx, ctx.tenantId);
  const seesReason = can(ctx, "write", "makeup_credits", s.branchId);

  const credits = (await tx.execute(sql`
    select m.id, m.version, m.enrolment_id, co.name as course_name, m.kind, m.status,
           (ms.starts_at at time zone ${tz})::date::text as missed_on,
           c.name as class_name, c.code as class_code,
           case when m.expires_at is null then null else ((m.expires_at at time zone ${tz})::date - 1)::text end as valid_until,
           (coalesce(ss.starts_at, rb.starts_at) at time zone ${tz})::date::text as scheduled_on,
           case when ss.id is not null then 'session' when rb.id is not null then 'separate' end as scheduled_kind,
           (extract(epoch from coalesce(ss.starts_at, rb.starts_at)) * 1000)::float8 as scheduled_starts_ms,
           (extract(epoch from coalesce(ss.ends_at, rb.ends_at)) * 1000)::float8 as scheduled_ends_ms,
           case when ss.id is not null then sc.code || ' · ' || sc.name end as scheduled_class,
           coalesce(sr.name, rr.name) as scheduled_room,
           coalesce(ss.starts_at, rb.starts_at) > now() as scheduled_upcoming,
           to_char(m.used_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as used_at,
           to_char(m.expired_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as expired_at,
           to_char(m.cancelled_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as cancelled_at,
           (m.cancelled_at at time zone ${tz})::date::text as cancelled_on,
           m.exception_reason, g.full_name as granted_by_name
      from makeup_credit m
      join class_session ms on ms.tenant_id = m.tenant_id and ms.id = m.missed_class_session_id
      join class c on c.tenant_id = ms.tenant_id and c.id = ms.class_id
      join enrolment e on e.tenant_id = m.tenant_id and e.id = m.enrolment_id
      join course co on co.tenant_id = e.tenant_id and co.id = e.course_id
      left join class_session ss on ss.tenant_id = m.tenant_id and ss.id = m.scheduled_class_session_id
      left join class sc on sc.tenant_id = ss.tenant_id and sc.id = ss.class_id
      left join room sr on sr.tenant_id = ss.tenant_id and sr.id = coalesce(ss.room_id, sc.room_id)
      left join room_booking rb on rb.tenant_id = m.tenant_id and rb.id = m.scheduled_room_booking_id
      left join room rr on rr.tenant_id = rb.tenant_id and rr.id = rb.room_id
      left join app_user g on g.tenant_id = m.tenant_id and g.id = m.granted_by
     where m.tenant_id = ${ctx.tenantId}::uuid and m.student_id = ${s.id}::uuid
     order by (m.status in ('available', 'scheduled')) desc, ms.starts_at desc, m.id`)) as unknown as CreditDb[];

  const withheld = (await tx.execute(sql`
    select w.enrolment_id, co.name as course_name, (cs.starts_at at time zone ${tz})::date::text as missed_on,
           c.name as class_name, w.reason, w.held_count, w.max_held,
           to_char(w.decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as decided_at
      from makeup_credit_withheld w
      join attendance a on a.tenant_id = w.tenant_id and a.class_session_id = w.missed_class_session_id
                       and a.student_id = w.student_id and a.status = 'excused'
      join class_session cs on cs.tenant_id = w.tenant_id and cs.id = w.missed_class_session_id and cs.status <> 'cancelled'
      join class c on c.tenant_id = cs.tenant_id and c.id = cs.class_id
      join enrolment e on e.tenant_id = w.tenant_id and e.id = w.enrolment_id
      join course co on co.tenant_id = e.tenant_id and co.id = e.course_id
     where w.tenant_id = ${ctx.tenantId}::uuid and w.student_id = ${s.id}::uuid
       and not exists (
         select 1 from makeup_credit m
          where m.tenant_id = w.tenant_id and m.enrolment_id = w.enrolment_id
            and m.missed_class_session_id = w.missed_class_session_id and m.status <> 'cancelled')
     order by cs.starts_at desc, w.id`)) as unknown as WithheldDb[];

  const canGrant = can(ctx, "write", "makeup_credits", s.branchId);
  const grantable = canGrant
    ? ((await tx.execute(sql`
        select a.id as attendance_id, ce.enrolment_id, co.name as course_name,
               (cs.starts_at at time zone ${tz})::date::text as missed_on, c.name as class_name
          from attendance a
          join class_session cs on cs.tenant_id = a.tenant_id and cs.id = a.class_session_id and cs.status <> 'cancelled'
          join class c on c.tenant_id = cs.tenant_id and c.id = cs.class_id
          join class_enrolment ce on ce.tenant_id = a.tenant_id and ce.id = a.class_enrolment_id
          join enrolment e on e.tenant_id = ce.tenant_id and e.id = ce.enrolment_id and e.branch_id = ${s.branchId}::uuid
          join course co on co.tenant_id = e.tenant_id and co.id = e.course_id
         where a.tenant_id = ${ctx.tenantId}::uuid and a.student_id = ${s.id}::uuid and a.status = 'absent'
           and cs.starts_at >= now() - make_interval(days => ${GRANTABLE_DAYS}::int)
           and coalesce(app_makeup_credit_expires_at(a.class_session_id) > now(), true)
           and not exists (
             select 1 from makeup_credit m
              where m.tenant_id = a.tenant_id and m.enrolment_id = ce.enrolment_id
                and m.missed_class_session_id = a.class_session_id and m.status <> 'cancelled')
         order by cs.starts_at desc, a.id
         limit ${GRANTABLE_LIMIT}`)) as unknown as GrantableDb[])
    : [];

  // Held count and sessions left for each enrolment the section talks about.
  const courseOf = new Map<string, string>();
  for (const r of credits) courseOf.set(r.enrolment_id, r.course_name);
  for (const r of withheld) courseOf.set(r.enrolment_id, r.course_name);
  for (const r of grantable) courseOf.set(r.enrolment_id, r.course_name);
  const enrolmentIds = [...courseOf.keys()];
  let held: HeldCount[] = [];
  let sessionsLeft: SessionsLeft[] = [];
  if (enrolmentIds.length > 0) {
    const [{ max }] = (await tx.execute(sql`select app_makeup_max_credits_held() as max`)) as unknown as { max: number | null }[];
    const unused = new Map<string, number>();
    for (const r of credits) if (r.status === "available" || r.status === "scheduled") unused.set(r.enrolment_id, (unused.get(r.enrolment_id) ?? 0) + 1);
    held = enrolmentIds.map((id) => ({ enrolmentId: id, courseName: courseOf.get(id)!, unused: unused.get(id) ?? 0, maxHeld: max ?? null }));
    const left = (await tx.execute(
      sql`select enrolment_id, sessions_purchased, sessions_left from app_enrolment_sessions_left(${uuidArray(enrolmentIds)})`,
    )) as unknown as { enrolment_id: string; sessions_purchased: number | null; sessions_left: number | null }[];
    sessionsLeft = left.map((r) => ({ enrolmentId: r.enrolment_id, sessionsPurchased: r.sessions_purchased, sessionsLeft: r.sessions_left }));
  }

  return {
    studentId: s.id,
    branchId: s.branchId,
    credits: credits.map((r) => ({
      id: r.id,
      version: r.version,
      enrolmentId: r.enrolment_id,
      courseName: r.course_name,
      kind: r.kind,
      status: r.status,
      missedOn: r.missed_on,
      className: r.class_name,
      classCode: r.class_code,
      validUntil: r.valid_until,
      expired: r.status === "expired",
      scheduledOn: r.scheduled_on,
      scheduled:
        r.scheduled_kind && r.scheduled_starts_ms !== null && r.scheduled_ends_ms !== null
          ? {
              kind: r.scheduled_kind,
              startsAt: new Date(r.scheduled_starts_ms).toISOString(),
              endsAt: new Date(r.scheduled_ends_ms).toISOString(),
              classLabel: r.scheduled_class,
              roomName: r.scheduled_room,
              upcoming: r.scheduled_upcoming === true,
            }
          : null,
      usedAt: iso(r.used_at),
      expiredAt: iso(r.expired_at),
      cancelledAt: iso(r.cancelled_at),
      cancelledOn: r.cancelled_on,
      exceptionReason: seesReason ? r.exception_reason : null,
      grantedByName: r.granted_by_name,
    })),
    withheld: withheld.map((r) => ({
      enrolmentId: r.enrolment_id,
      courseName: r.course_name,
      missedOn: r.missed_on,
      className: r.class_name,
      reason: r.reason,
      heldCount: r.held_count,
      maxHeld: r.max_held,
      decidedAt: iso(r.decided_at)!,
    })),
    held,
    sessionsLeft,
    canGrant,
    grantable: grantable.map(
      (r): GrantableMark => ({ attendanceId: r.attendance_id, enrolmentId: r.enrolment_id, courseName: r.course_name, missedOn: r.missed_on, className: r.class_name }),
    ),
  };
}

/**
 * Grants a make-up credit as an exception for an `absent` mark (AC4): owner or branch manager of
 * the mark's branch, with a reason of 1 to 500 characters. The limit is not applied (defaults row
 * 197). An excused mark earns an excused credit, never an exception (`makeup.not_absent`). An absence whose make-up period is over is refused (`makeup.expired`).
 */
export async function grantMakeupException(deps: MakeupDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ creditId: string }>> {
  authorize(ctx, "write", "makeup_credits", null, entity());
  const parsed = grantExceptionSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const attendanceId = parsed.data.attendanceId.toLowerCase();
  const reason = normalizeReason(parsed.data.reason);
  if (reason === "") return fail("makeup.reason_required");
  if (reason.length > EXCEPTION_REASON_MAX) return fail("validation.too_long", { meta: { max: EXCEPTION_REASON_MAX } });
  const { tx } = deps;

  const [mark] = (await tx.execute(sql`
    select a.id, a.status, a.branch_id, a.student_id, a.class_session_id, a.class_id, ce.enrolment_id,
           (cs.starts_at at time zone t.time_zone)::date::text as missed_on, cs.status as session_status
      from attendance a
      join class_enrolment ce on ce.tenant_id = a.tenant_id and ce.id = a.class_enrolment_id
      join class_session cs on cs.tenant_id = a.tenant_id and cs.id = a.class_session_id
      join tenant t on t.id = a.tenant_id
     where a.tenant_id = ${ctx.tenantId}::uuid and a.id = ${attendanceId}::uuid`)) as unknown as {
    id: string;
    status: string;
    branch_id: string;
    student_id: string;
    class_session_id: string;
    class_id: string;
    enrolment_id: string;
    missed_on: string;
    session_status: string;
  }[];
  if (!mark) return fail("not_found");
  authorize(ctx, "write", "makeup_credits", mark.branch_id, entity(mark.student_id));
  if (mark.status !== "absent" || mark.session_status === "cancelled") return fail("makeup.not_absent");

  // The make-up period of this absence is over: a credit would be born past its date.
  const [{ live }] = (await tx.execute(
    sql`select coalesce(app_makeup_credit_expires_at(${mark.class_session_id}::uuid) > now(), true) as live`,
  )) as unknown as { live: boolean }[];
  if (!live) return fail("makeup.expired");

  const tz = await tenantTimeZone(tx, ctx.tenantId);
  try {
    const created = await tx.transaction(async (sp) => {
      const [row] = (await sp.execute(sql`
        insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason, expires_at)
        values (${ctx.tenantId}::uuid, ${mark.branch_id}::uuid, ${mark.enrolment_id}::uuid, ${mark.student_id}::uuid,
                ${mark.class_session_id}::uuid, 'exception', ${reason}, app_makeup_credit_expires_at(${mark.class_session_id}::uuid))
        returning id, case when expires_at is null then null else ((expires_at at time zone ${tz})::date - 1)::text end as valid_until`)) as unknown as {
        id: string;
        valid_until: string | null;
      }[];
      await writeAudit(sp, {
        action: "makeup_credit.granted",
        entityType: "makeup_credit",
        entityId: row.id,
        branchId: mark.branch_id,
        metadata: {
          enrolmentId: mark.enrolment_id,
          studentId: mark.student_id,
          classId: mark.class_id,
          missedOn: mark.missed_on,
          validUntil: row.valid_until,
          reasonSet: true,
        },
        request: deps.request,
      });
      return row;
    });
    return ok({ creditId: created.id });
  } catch (e) {
    const c = pgError(e);
    if (c.code === "23505" && c.constraint_name === "makeup_credit_tenant_enrolment_session_live_key") return fail("makeup.already_granted");
    if (c.code === "23514" && c.constraint_name === "makeup_credit_not_missed") return fail("makeup.not_absent");
    if (c.code === "23503" && (c.constraint_name === "makeup_credit_enrolment_fk" || c.constraint_name === "makeup_credit_missed_session_fk")) {
      return fail("makeup.not_absent");
    }
    if (c.code === "42501" && c.constraint_name === "makeup_credit_exception_role") return fail("auth.forbidden");
    throw e;
  }
}

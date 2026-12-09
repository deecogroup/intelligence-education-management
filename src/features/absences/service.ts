// Announced absences recorded by staff (issue #96). The front desk or a branch manager records
// an absence a parent announced (one day or a range, with a reason); the teacher sees it as an
// excused pre-mark through app_session_absences() (migration 0022), and nothing writes
// attendance. 0007 order: authorize → zod → re-read under RLS → authorize on the row's branch →
// write → audit, all in the caller's withTenant transaction.
import { and, asc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { absenceReport, student, type Tx } from "@/db";
import { type StudentDeps } from "@/features/students/service";
import { tenantToday } from "@/lib/tenancy/today";
import { fieldErrors } from "@/features/students/schemas";
import { writeAudit } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { cover, daysBetween, deleteAbsenceSchema, MAX_ABSENCE_DAYS, nextDay, prevDay, recordAbsenceSchema } from "./schema";

const invalid = (fields: Record<string, string>) => fail("validation.invalid", { fields: fields as Record<string, ErrorCode> });

export type AbsenceSession = {
  id: string;
  startsAt: Date;
  endsAt: Date;
  status: string;
  className: string;
};

export type StudentAbsence = {
  id: string;
  fromDate: string;
  toDate: string;
  reason: string | null;
  source: string;
  status: string;
  /** Before its first day (tenant time zone): it can still be deleted (AC5). */
  upcoming: boolean;
  version: number;
  sessions: AbsenceSession[];
};

/** The student's scheduled sessions on days in [from, to] (tenant-local), while on the roster and not paused. */
export async function sessionsInRange(tx: Tx, studentId: string, fromDate: string, toDate: string, timeZone: string): Promise<AbsenceSession[]> {
  // One call for all of the student's class enrolments (the function takes up to 1000 ids).
  const rows = (await tx.execute(sql`
    with pp as materialized (
      select * from app_enrolment_pause_periods(array(select e.enrolment_id from class_enrolment e where e.student_id = ${studentId}))
    )
    select cs.id, cs.starts_at, cs.ends_at, cs.status, c.name as class_name
      from class_session cs
      join class_enrolment ce on ce.tenant_id = cs.tenant_id and ce.class_id = cs.class_id and ce.student_id = ${studentId}
      join class c on c.tenant_id = cs.tenant_id and c.id = cs.class_id
     where cs.status <> 'cancelled'
       and (cs.starts_at at time zone ${timeZone})::date between ${fromDate}::date and ${toDate}::date
       and ce.joined_on <= (cs.starts_at at time zone ${timeZone})::date
       and (ce.left_on is null or ce.left_on >= (cs.starts_at at time zone ${timeZone})::date)
       -- A paused student is not expected on those days (#123, defaults row 136). The definer function shows the dates to every
       -- staff role (the pause rows themselves are the manager's and accountant's, so a direct read would miss them for sales).
       and not exists (
         select 1 from pp
          where pp.enrolment_id = ce.enrolment_id
            and (cs.starts_at at time zone ${timeZone})::date between pp.starts_on and pp.ends_on)
     order by cs.starts_at, cs.id`)) as unknown as {
    id: string;
    starts_at: string | Date;
    ends_at: string | Date;
    status: string;
    class_name: string;
  }[];
  return rows.map((r) => ({ id: r.id, startsAt: new Date(r.starts_at), endsAt: new Date(r.ends_at), status: r.status, className: r.class_name }));
}

/** The student as stored and visible; checks the write right on the student's branch. */
async function studentForAbsence(tx: Tx, ctx: PermissionContext, id: string) {
  const [row] = await tx.select({ id: student.id, branchId: student.branchId }).from(student).where(eq(student.id, id));
  if (!row) return null;
  authorize(ctx, "write", "students", row.branchId, { entity: { type: "student", id: row.id } });
  return row;
}

/** One writer per student at a time (record and delete), so concurrent saves and deletes queue. */
const lockStudent = (tx: Tx, id: string) => tx.execute(sql`select 1 from student where id = ${id} for no key update`);

/** Reasons side by side; past 500 characters the newest reason is kept whole and older ones are cut. */
export function joinReasons(reasons: (string | null)[]): string {
  const unique = [...new Set(reasons.filter((r): r is string => !!r))];
  const joined = unique.join(" / ");
  if (joined.length <= 500) return joined;
  const newest = unique.at(-1)!;
  const room = 500 - newest.length - " / ".length - 1;
  if (room <= 0) return newest;
  const older = Array.from(unique.slice(0, -1).join(" / ")).slice(0, room).join("");
  return `${older}… / ${newest}`;
}

/**
 * AC1, AC4: records an announced absence (source staff, status recorded). Recorded staff reports
 * of the student at its branch whose dates overlap or touch the new ones are merged into one report covering all
 * of them (the earliest is kept; the others are deleted; reasons are kept side by side).
 */
export async function recordAbsence(deps: StudentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string; merged: boolean; sessions: AbsenceSession[] }>> {
  authorize(ctx, "write", "students", null, { entity: { type: "student" } });
  const parsed = recordAbsenceSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  if (input.toDate < input.fromDate) return invalid({ toDate: "absences.invalid_range" });
  if (daysBetween(input.fromDate, input.toDate) + 1 > MAX_ABSENCE_DAYS) return invalid({ toDate: "absences.range_too_long" });

  const { tx } = deps;
  const s = await studentForAbsence(tx, ctx, input.studentId);
  if (!s) return fail("not_found");
  await lockStudent(tx, s.id);
  const { today, timeZone } = await tenantToday(deps, ctx.tenantId);
  if (input.fromDate < today) return invalid({ fromDate: "absences.in_past" });

  const dayBefore = prevDay(input.fromDate);
  const touching = await tx
    .select()
    .from(absenceReport)
    .where(
      and(
        eq(absenceReport.studentId, s.id),
        eq(absenceReport.branchId, s.branchId),
        eq(absenceReport.source, "staff"),
        eq(absenceReport.status, "recorded"),
        isNull(absenceReport.classSessionId),
        lte(absenceReport.fromDate, nextDay(input.toDate)),
        gte(absenceReport.toDate, dayBefore),
      ),
    )
    .orderBy(asc(absenceReport.fromDate), asc(absenceReport.createdAt), asc(absenceReport.id));

  const range = cover([input, ...touching]);
  let id: string;
  if (touching.length === 0) {
    const [row] = await tx
      .insert(absenceReport)
      .values({ tenantId: ctx.tenantId, branchId: s.branchId, studentId: s.id, ...range, reason: input.reason, source: "staff", status: "recorded" })
      .returning({ id: absenceReport.id });
    id = row.id;
  } else {
    const [keep, ...rest] = touching;
    const updated = await tx
      .update(absenceReport)
      .set({ ...range, reason: joinReasons([...touching.map((t) => t.reason), input.reason]), version: sql`${absenceReport.version} + 1` })
      .where(eq(absenceReport.id, keep.id))
      .returning({ id: absenceReport.id });
    // Under the student lock nothing else changes these rows; a miss rolls the whole save back.
    if (updated.length !== 1) throw new Error("absence merge: the kept report changed under the student lock");
    for (const r of rest) {
      const gone = await tx.delete(absenceReport).where(eq(absenceReport.id, r.id)).returning({ id: absenceReport.id });
      if (gone.length !== 1) throw new Error("absence merge: a merged report changed under the student lock");
    }
    id = keep.id;
  }

  const sessions = await sessionsInRange(tx, s.id, range.fromDate, range.toDate, timeZone);
  await writeAudit(tx, {
    action: "absence.recorded",
    entityType: "absence_report",
    entityId: id,
    branchId: s.branchId,
    metadata: { studentId: s.id, ...range, mergedCount: touching.length, mergedIds: touching.slice(1).map((t) => t.id), lessonCount: sessions.length },
    request: deps.request,
  });
  return ok({ id, merged: touching.length > 0, sessions });
}

/** AC5: deletes an announced absence before its first day; later it is history. */
export async function deleteAbsence(deps: StudentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "students", null, { entity: { type: "student" } });
  const parsed = deleteAbsenceSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { tx } = deps;
  const s = await studentForAbsence(tx, ctx, parsed.data.studentId);
  if (!s) return fail("not_found");
  await lockStudent(tx, s.id);
  const [row] = await tx
    .select()
    .from(absenceReport)
    .where(and(eq(absenceReport.id, parsed.data.id), eq(absenceReport.studentId, s.id)));
  if (!row) return fail("not_found");
  // Staff delete only what staff recorded; portal, Zalo and email reports go through review (#97).
  if (row.source !== "staff") return fail("not_found");
  if (row.version !== parsed.data.version) return fail("conflict.stale");
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (row.fromDate <= today) return fail("absences.already_started");
  await tx.delete(absenceReport).where(eq(absenceReport.id, row.id));
  await writeAudit(tx, {
    action: "absence.deleted",
    entityType: "absence_report",
    entityId: row.id,
    branchId: row.branchId,
    metadata: { studentId: s.id, fromDate: row.fromDate, toDate: row.toDate },
    request: deps.request,
  });
  return ok({ id: row.id });
}

/** The student's absence reports ending today or later, with their sessions (profile screen). */
export async function listStudentAbsences(deps: StudentDeps, ctx: PermissionContext, studentId: string): Promise<StudentAbsence[]> {
  const { tx } = deps;
  const { today, timeZone } = await tenantToday(deps, ctx.tenantId);
  const rows = await tx
    .select()
    .from(absenceReport)
    .where(and(eq(absenceReport.studentId, studentId), gte(absenceReport.toDate, today)))
    .orderBy(asc(absenceReport.fromDate), asc(absenceReport.id));
  const out: StudentAbsence[] = [];
  for (const r of rows) {
    out.push({
      id: r.id,
      fromDate: r.fromDate,
      toDate: r.toDate,
      reason: r.reason,
      source: r.source,
      status: r.status,
      upcoming: r.fromDate > today,
      version: r.version,
      sessions: await sessionsInRange(tx, studentId, r.fromDate, r.toDate, timeZone),
    });
  }
  return out;
}

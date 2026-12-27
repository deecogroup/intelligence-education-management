// Trial lessons (issue #154, slice D; architecture.md §4 "Migrated: trial lessons"). Sales put a
// lead into a real session as a trial: the place itself is slice C's (src/features/classes/
// trial-places.ts, the only writer of those rows); this service owns the checks around it, the
// lead's stage and the family's confirmation. Rules:
// - Who (AC5): owner, branch managers and sales of the lead's branch (permission map `leads`
//   write). HR, accountants, teachers and other branches: 403, audited by the entry point.
//   A lead, session or place the caller cannot see is `not_found`.
// - A lead that is `enrolled` or `lost` cannot be booked (reopen it first, `trials.lead_closed`).
// - Clashes (AC2, #100): the student's other places overlapping the session. Owner and branch
//   manager may save with a reason (`schedule.clash_override_roles`); sales are stopped.
// - Capacity: slice C's placeTrial (same decision as the roster add, defaults rows 24, 228).
// - Stage (AC3, defaults rows 6, 229): booking moves enquiry, placement_test and trial_done leads
//   to `trial` through app_lead_move when the center uses the trial stages.
// - Confirmation (AC3, defaults row 231): a `trial_confirmation` request only when the student's
//   latest `messages` consent is granted; otherwise nothing is filed (`no_consent`). One per
//   booking (its occasion is the place), so booking again after a cancel sends a new one (#313).
// - Cancel (defaults row 233): deletes the place, refused once attendance exists; no stage change.
// - Lock order: class (placeTrial), then lead (app_lead_move). The student is never locked.
// - Audit entries carry ids, the local day, stages and outcomes only; no names, phones or text.
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { lead, classSession, classEnrolment, type Tx } from "@/db";
import { messagesConsentGranted } from "@/features/students/consent";
import { CLASH_OVERRIDE_REASON_CODES, OVERRIDE_REASON_CODES, writeAudit, type AuditRequest } from "@/lib/audit";
import { checkClashes } from "@/features/clashes/service";
import type { ClassClashesDetails } from "@/features/clashes/types";
import { placeTrial, removeTrialPlace } from "@/features/classes/trial-places";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { fail, ok, type Result } from "@/lib/errors";
import { enqueueMessage, trialBookingOccasion } from "@/lib/messaging/queue/enqueue";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { authorize, can, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSetting } from "@/lib/settings/read";
import type { LeadStage, ClassSessionStatus, AttendanceStatus } from "@/db/schema";
import { bookingMovesStage, leadClosed, trialState } from "./rules";
import type { LeadTrial, TrialBooked, TrialConfirmationOutcome } from "./types";

export type TrialDeps = { tx: Tx; request?: AuditRequest; now?: () => Date; jobs?: JobSender };

export const bookTrialSchema = z.strictObject({
  studentId: z.uuid(),
  classSessionId: z.uuid(),
  /** Why the class maximum is passed (owner or branch manager). */
  reasonCode: z.enum(OVERRIDE_REASON_CODES).nullish(),
  clashOverride: z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish(),
  sendConfirmation: z.boolean().default(true),
});
export type BookTrialInput = z.input<typeof bookTrialSchema>;

const cancelTrialSchema = z.strictObject({ placeId: z.uuid() });

const leadEntity = (studentId?: string) => ({ entity: { type: "student" as const, id: studentId } });

/** AC1-AC3: books a lead into a session as a trial for the session's day. */
export async function bookTrial(deps: TrialDeps, ctx: PermissionContext, raw: unknown): Promise<Result<TrialBooked>> {
  authorize(ctx, "write", "leads", null, leadEntity());
  const parsed = bookTrialSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const input = parsed.data;
  const { tx } = deps;
  const studentId = input.studentId.toLowerCase();
  const sessionId = input.classSessionId.toLowerCase();

  const [row] = await tx
    .select({ stage: lead.stage, branchId: lead.branchId })
    .from(lead)
    .where(and(eq(lead.tenantId, ctx.tenantId), eq(lead.studentId, studentId)));
  if (!row) return fail("not_found");
  authorize(ctx, "write", "leads", row.branchId, leadEntity(studentId));
  if (leadClosed(row.stage)) return fail("trials.lead_closed");

  const [session] = await tx
    .select({
      id: classSession.id,
      classId: classSession.classId,
      branchId: classSession.branchId,
      startsAt: classSession.startsAt,
      endsAt: classSession.endsAt,
    })
    .from(classSession)
    .where(and(eq(classSession.tenantId, ctx.tenantId), eq(classSession.id, sessionId)));
  if (!session) return fail("not_found");
  if (session.branchId !== row.branchId) return fail("trials.other_branch");

  // Student clashes (#100): the lead's other places overlapping this session. A clash is an
  // override-severity finding: owner and branch manager save with a reason, sales are stopped.
  const report = await checkClashes(tx, ctx, {
    branchId: session.branchId,
    sessions: [{ key: session.id, startsAt: session.startsAt, endsAt: session.endsAt, teacherId: null, roomId: null }],
    classId: null,
    studentIds: [studentId],
    excludeSessionIds: [session.id],
    kinds: ["student"],
  });
  if (report.needsOverride && !input.clashOverride) {
    const details: ClassClashesDetails = {
      clashes: report.clashes,
      canOverride: report.canOverride,
      timeZone: await tenantTimeZone(tx, ctx.tenantId),
    };
    return fail("trials.clashes", { details });
  }
  if (report.needsOverride && !report.canOverride) {
    return fail("classes.clash_override_not_allowed", { fields: { clashOverride: "classes.clash_override_not_allowed" } });
  }

  // Capacity and the insert: locks the class row first.
  const placed = await placeTrial(deps, ctx, { classSessionId: session.id, studentId, reasonCode: input.reasonCode });
  if (!placed.ok) return placed;
  const place = placed.data;

  // The lead, locked after the class (lock order). Read again: the stage may have moved meanwhile.
  const [current] = await tx
    .select({ stage: lead.stage })
    .from(lead)
    .where(and(eq(lead.tenantId, ctx.tenantId), eq(lead.studentId, studentId)))
    .for("update");
  // Closed meanwhile: a returned failure still commits the transaction, so the place is removed here.
  if (current && leadClosed(current.stage)) {
    await tx.delete(classEnrolment).where(and(eq(classEnrolment.tenantId, ctx.tenantId), eq(classEnrolment.id, place.placeId)));
    return fail("trials.lead_closed");
  }
  const fromStage: LeadStage = current?.stage ?? row.stage;
  let stage: LeadStage = fromStage;
  let stageMoved = false;
  if (bookingMovesStage(fromStage, await getTenantSetting(tx, "leads.trial_stages"))) {
    const [r] = (await tx.execute(
      sql`select app_lead_move(${studentId}::uuid, 'trial'::text, null::text, null::text) as id`,
    )) as unknown as { id: string }[];
    stage = "trial";
    stageMoved = true;
    await writeAudit(tx, {
      action: "lead.moved",
      entityType: "student",
      entityId: studentId,
      branchId: row.branchId,
      metadata: {
        eventId: r.id,
        fromStage,
        toStage: "trial",
        lostReason: null,
        automatic: true,
        memoSet: false,
        followUpChanged: false,
        trialPlaceId: place.placeId,
      },
      request: deps.request,
    });
  }

  let confirmation: TrialConfirmationOutcome;
  if (!input.sendConfirmation) confirmation = "not_sent";
  else if (await messagesConsentGranted(tx, ctx, studentId)) {
    await enqueueMessage(
      tx,
      { ...ctx, branchIds: [...ctx.branchIds] },
      {
        type: "trial_confirmation",
        branchId: place.branchId,
        studentId,
        recipient: { kind: "student" },
        relatedId: session.id,
        occasion: trialBookingOccasion(place.placeId),
      },
      deps.jobs,
    );
    confirmation = "queued";
  } else confirmation = "no_consent";

  await writeAudit(tx, {
    action: "trial.booked",
    entityType: "class_enrolment",
    entityId: place.placeId,
    branchId: place.branchId,
    metadata: {
      classId: place.classId,
      studentId,
      trialOn: place.day,
      startsAt: place.startsAt,
      fromStage,
      stageMoved,
      confirmation,
      overMaximum: place.overMaximum,
      ...(place.overMaximum && input.reasonCode ? { reasonCode: input.reasonCode } : {}),
    },
    request: deps.request,
  });
  if (report.needsOverride && input.clashOverride) {
    const own = report.clashes.filter((c) => c.severity === "override");
    const starts = own.map((c) => c.startsAt).sort();
    await writeAudit(tx, {
      action: "class.clash_overridden",
      entityType: "class",
      entityId: place.classId,
      branchId: place.branchId,
      metadata: {
        reasonCode: input.clashOverride.reasonCode,
        via: "trial_booked",
        kinds: ["student"],
        clashCount: own.length,
        studentIds: [studentId],
        firstStartsAt: starts[0],
        lastStartsAt: starts[starts.length - 1],
      },
      request: deps.request,
    });
  }
  return ok({ placeId: place.placeId, stage, stageMoved, confirmation, overMaximum: place.overMaximum });
}

/** Cancels a trial that has no attendance. The lead's stage stays and no message is sent (defaults row 233). */
export async function cancelTrial(deps: TrialDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ placeId: string }>> {
  authorize(ctx, "write", "leads", null, leadEntity());
  const parsed = cancelTrialSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const placeId = parsed.data.placeId.toLowerCase();
  // The lead is the student's: its branch decides who may cancel (a lead writer of that branch).
  // Authorized before the place is removed.
  const [place] = await deps.tx
    .select({ branchId: classEnrolment.branchId, studentId: classEnrolment.studentId })
    .from(classEnrolment)
    .where(and(eq(classEnrolment.tenantId, ctx.tenantId), eq(classEnrolment.id, placeId), eq(classEnrolment.tag, "trial")));
  if (place) authorize(ctx, "write", "leads", place.branchId, leadEntity(place.studentId));
  const removed = await removeTrialPlace(deps, ctx, { placeId });
  if (!removed.ok) return removed;
  const r = removed.data;
  await writeAudit(deps.tx, {
    action: "trial.cancelled",
    entityType: "class_enrolment",
    entityId: placeId,
    branchId: r.branchId,
    metadata: { classId: r.classId, studentId: r.studentId, trialOn: r.day, ...(r.startsAt ? { startsAt: r.startsAt } : {}) },
    request: deps.request,
  });
  return ok({ placeId });
}

type TrialRow = {
  placeId: string;
  branchId: string;
  classId: string;
  classCode: string;
  className: string;
  day: string;
  sessionId: string | null;
  startsMs: number | null;
  sessionStatus: ClassSessionStatus | null;
  mark: AttendanceStatus | null;
};

/**
 * The lead detail's trial list: the student's trial places with their session of that day and its
 * attendance mark, in one statement. `[]` for roles that do not read leads.
 */
export async function listLeadTrials(tx: Tx, ctx: PermissionContext, studentId: string): Promise<LeadTrial[]> {
  if (!can(ctx, "read", "leads")) return [];
  const timeZone = await tenantTimeZone(tx, ctx.tenantId);
  const rows = (await tx.execute(sql`
    select ce.id::text as "placeId", ce.branch_id::text as "branchId", c.id::text as "classId", c.code as "classCode",
           c.name as "className", ce.joined_on::text as day, s.id::text as "sessionId",
           (extract(epoch from s.starts_at) * 1000)::float8 as "startsMs", s.status as "sessionStatus", a.status as mark
      from class_enrolment ce
      join class c on c.tenant_id = ce.tenant_id and c.id = ce.class_id
      left join lateral (
        select s2.* from class_session s2
         where s2.tenant_id = ce.tenant_id and s2.class_id = ce.class_id
           and (s2.starts_at at time zone ${timeZone})::date = ce.joined_on
         order by (s2.status = 'cancelled'), s2.starts_at limit 1) s on true
      left join attendance a on a.tenant_id = ce.tenant_id and a.class_enrolment_id = ce.id and a.class_session_id = s.id
     where ce.tenant_id = ${ctx.tenantId} and ce.student_id = ${studentId}::uuid and ce.tag = 'trial'
     order by ce.joined_on desc, s.starts_at, ce.id`)) as unknown as TrialRow[];
  return rows.map((r) => ({
    placeId: r.placeId,
    classId: r.classId,
    classCode: r.classCode,
    className: r.className,
    classSessionId: r.sessionId,
    startsAt: r.startsMs === null ? null : new Date(r.startsMs).toISOString(),
    day: r.day,
    sessionStatus: r.sessionStatus,
    mark: r.mark,
    state: trialState(r.mark, r.sessionStatus),
    canCancel: r.mark === null && can(ctx, "write", "leads", r.branchId),
  }));
}

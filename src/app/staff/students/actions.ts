"use server";

// Student form, parents and consent (issue #33): Server Actions. 0007 order: requireStaff, then
// the service (zod, authorize on the re-read row, one withTenant transaction, audit). A refusal
// is `auth.forbidden` with a permission.denied audit entry (handleStaffAction).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { deleteAbsence, recordAbsence } from "@/features/absences/service";
import {
  addGuardian,
  createStudent,
  lookupParentPhone,
  recordConsent,
  removeGuardian,
  updateGuardian,
  updateGuardianLink,
  updateStudent,
  type StudentDeps,
} from "@/features/students/service";
import { studentFieldsEnabled } from "@/features/student-fields/flag";
import { grantMakeupException } from "@/features/makeup-credits/service";
import { createEnrolment } from "@/features/enrolments/service";
import { quotePrice } from "@/features/pricing/service";
import { savePaymentSchedule } from "@/features/payment-schedules/service";
import { inputEnrolment, runThenSyncOverdue } from "@/features/follow-ups/after-payment";
import { correctEnrolmentPayment, recordEnrolmentPayment, voidEnrolmentPayment } from "@/features/payments/service";
import { decideEnrolmentRefund, markStudentLeft, proposeEnrolmentRefund, requestEnrolmentRefund } from "@/features/refunds/service";
import { cancelPause, changePauseEnd, endPauseToday, pauseEnrolment } from "@/features/pauses/service";
import { listPlacementClasses, proposeEnrolmentTransfer, transferEnrolmentCommand } from "@/features/transfers/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { ok, type Result } from "@/lib/errors";
import type { PermissionContext } from "@/lib/permissions";
import { handleStaffAction } from "@/lib/permissions";
import { normalizeVnPhone } from "@/lib/phone";

/**
 * Issue #314: a write that the open screen shows revalidates the student pages. Next then renders the
 * page again inside this Server Action response (a render that page-view.ts does not count as a
 * view), so the client must not call router.refresh() (a client refresh is a plain GET and writes a
 * second view audit entry). Only a success revalidates; a refusal leaves the screen as it is.
 */
function revalidateStudents() {
  revalidatePath("/staff/students", "layout");
}

/**
 * The same revalidation on request, for the dialogs that keep their success message on screen until
 * the user closes them (the payment's or refund's buttons leave the list once it is done), so the
 * write itself must not revalidate. Called when such a dialog closes.
 */
export async function refreshStudentPagesAction(): Promise<void> {
  await handleStaffAction(async () => {
    await requireStaff();
    revalidateStudents();
  });
}

type Command<T> = (deps: StudentDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<T>>;

async function run<T>(command: Command<T>, input: unknown, revalidate = false, studentForm = false): Promise<Result<T>> {
  const result = await handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    // The student form's own fields (#172) are read only once the session is checked.
    const given = studentForm ? withFlaggedFields(input) : input;
    return withTenant(session.ctx, (tx) => command({ tx, request }, session, given));
  });
  if (revalidate && result.ok) revalidateStudents();
  return result;
}

/**
 * Like run(), for the commands that change what an enrolment owes or when (issue #118 AC5, issue
 * #257 AC1): payments, voids, corrections, refunds, transfers, schedule edits and pauses. Once the
 * command has succeeded, the overdue sync of the enrolments it changed runs in a savepoint of the
 * same transaction, as the signed-in user (sales too), so an open overdue task closes at once when
 * the enrolment is no longer overdue (and opens again when it is). Only those enrolments, no
 * tenant-wide lock. A failure there never undoes the command: the daily job does the same work.
 */
async function runPayment<T>(command: Command<T>, input: unknown, enrolmentIds: (value: T) => readonly string[], revalidate = true): Promise<Result<T>> {
  const result = await handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, async (tx) => {
      return runThenSyncOverdue({ tx, request }, session, () => command({ tx, request }, session, input), enrolmentIds);
    });
  });
  if (revalidate && result.ok) revalidateStudents();
  return result;
}

/**
 * A saved student opens its profile by a server-side redirect, not by a client router.push() after
 * the action returns. The save revalidates the student pages; when a client navigation is
 * dispatched while that action is still running, Next discards the action's own navigation and
 * issues a plain refresh of the new URL once the queue drains (action.didRevalidate ->
 * needsRefresh), which renders the profile a second time and writes a second student.viewed entry
 * (issue #331 CI: about one save in three). A redirect keeps it one round trip and one render. That
 * render of the target page does not carry the next-action header (observed with Next 16, issue #473), so
 * it counts as an ordinary view and auditPageView() writes exactly one student.viewed entry. After an
 * edit that is a second entry next to the edit page's: it over-logs and never under-logs, which is
 * acceptable, and the 30-minute de-duplication does not apply to this path. A refusal is still
 * returned as a result and keeps the form on screen.
 */
async function saveAndOpen<T>(command: Command<T>, input: unknown, studentId: (value: T) => string, studentForm = false): Promise<Result<T>> {
  const result = await run(command, input, true, studentForm);
  if (result.ok) redirect(`/staff/students/${studentId(result.data)}`);
  return result;
}

/**
 * The center's own fields (#172) are behind FEATURE_STUDENT_FIELDS: while it is off the form's `customFields` is
 * dropped, so nothing about them is read, checked or saved.
 */
function withFlaggedFields(input: unknown): unknown {
  if (studentFieldsEnabled() || typeof input !== "object" || input === null || !("customFields" in input)) return input;
  const rest: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  delete rest.customFields;
  return rest;
}

export async function createStudentAction(input: unknown) {
  return saveAndOpen(createStudent, input, (d) => d.id, true);
}
export async function updateStudentAction(input: unknown) {
  return saveAndOpen(updateStudent, input, (d) => d.id, true);
}
export async function addGuardianAction(input: unknown) {
  return run(addGuardian, input, true);
}
export async function removeGuardianAction(input: unknown) {
  return run(removeGuardian, input, true);
}
export async function updateGuardianLinkAction(input: unknown) {
  return run(updateGuardianLink, input, true);
}
export async function updateGuardianAction(input: unknown) {
  return run(updateGuardian, input, true);
}
export async function recordConsentAction(input: unknown) {
  return run(recordConsent, input, true);
}
/** Enrol a student in a course (issue #34). */
export async function createEnrolmentAction(input: unknown): Promise<Result<{ id: string; studentId: string }>> {
  // Opens the profile by a server redirect, like a saved student (see saveAndOpen; issue #473).
  return saveAndOpen(createEnrolment, input, (d) => d.studentId);
}

/**
 * Issue #111: the price calculator of the enrol form (fee, promotions valid today with amounts). Called
 * when the course changes and after a refused save; ticking recomputes in the browser (computeQuote).
 */
export async function quotePriceAction(input: unknown) {
  return run(quotePrice, input);
}

/**
 * AC2: as staff type a parent phone, whether it belongs to a parent of the center and which
 * children they have (names only for the user's branches). A Server Action rather than a GET
 * route: it is a tenant-wide query by phone, not a read of a record by id.
 */
export async function lookupParentPhoneAction(phone: unknown) {
  return run(async (deps, ctx, raw) => {
    const normalized = typeof raw === "string" ? normalizeVnPhone(raw) : null;
    if (!normalized) return ok({ guardian: null, children: [] });
    return ok(await lookupParentPhone(deps, ctx, normalized));
  }, phone);
}

/** Issue #125: grant a make-up credit as an exception for an absent mark, with a reason (owner, branch manager). */
export async function grantMakeupExceptionAction(input: unknown) {
  return run(grantMakeupException, input, true);
}

/** Issue #96: record an announced absence (merged with overlapping ones). */
export async function recordAbsenceAction(input: unknown) {
  return run(recordAbsence, input, true);
}
/** Issue #96 AC5: delete an announced absence before it starts. */
export async function deleteAbsenceAction(input: unknown) {
  return run(deleteAbsence, input, true);
}

/**
 * Issue #83: save an enrolment's payment schedule (the whole schedule, with the loaded stamp).
 * New due dates can make the enrolment overdue or no longer overdue: its overdue task follows (#257).
 */
export async function savePaymentScheduleAction(input: unknown) {
  return runPayment(savePaymentSchedule, input, () => inputEnrolment(input));
}

/**
 * Issue #84: record a payment against an enrolment. The dialog sends the idempotency key it made
 * when it opened, so a double click or a resend replays the first payment (AC7).
 */
export async function recordPaymentAction(input: unknown) {
  return runPayment(recordEnrolmentPayment, input, () => inputEnrolment(input));
}

/** Issue #86: void a payment with a required reason (the payment stays, shown struck through). */
export async function voidPaymentAction(input: unknown) {
  return runPayment(voidEnrolmentPayment, input, (v) => [v.enrolmentId], false);
}

/** Issue #86: correct a payment (void plus a new linked payment); the dialog's idempotency key makes a resend a replay. */
export async function correctPaymentAction(input: unknown) {
  return runPayment(correctEnrolmentPayment, input, (v) => [v.enrolmentId], false);
}

/** Issue #121: request a refund of an enrolment (recorded at once when the center needs no approval). */
export async function requestRefundAction(input: unknown) {
  return runPayment(requestEnrolmentRefund, input, () => inputEnrolment(input));
}

/** Issue #121: approve (record) or reject a requested refund. */
export async function decideRefundAction(input: unknown) {
  return runPayment(decideEnrolmentRefund, input, (v) => [v.enrolmentId], false);
}

/** Issue #121 AC1: the proposed refund for another effective date. */
export async function refundProposalAction(input: unknown) {
  return run(proposeEnrolmentRefund, input);
}

/**
 * Issue #121 AC4: the refund ended the student's last enrolment; mark the student as left with a
 * reason. No overdue sync: it changes the student only (refused while an enrolment is active) and
 * no money row; the refund that ended the enrolment already synced it.
 */
export async function markStudentLeftAction(input: unknown) {
  return run(markStudentLeft, input, true);
}

/**
 * Issue #122: transfer an enrolment to another course or branch. One call per confirmation (the
 * dialog's idempotency key). Like the payment commands, the overdue sync runs afterwards: the old
 * enrolment ended (and may owe), the new one has a schedule to follow.
 */
export async function transferEnrolmentAction(input: unknown) {
  return runPayment(transferEnrolmentCommand, input, (v) => [...inputEnrolment(input), v.toEnrolmentId], false);
}

/** Issue #122 AC1: the proposed transfer for another transfer date. */
export async function transferProposalAction(input: unknown) {
  return run(proposeEnrolmentTransfer, input);
}

/** Issue #122 AC4: the classes of the new course at the new branch, to place the student in one. */
export async function placementClassesAction(input: unknown) {
  return run(listPlacementClasses, input);
}

/**
 * Issue #123: pause an enrolment from and to a date, with a reason (owner and branch managers;
 * longer than the limit is the owner's). Pauses move the enrolment's schedule, so this and the
 * three pause changes below sync its overdue task afterwards (#257).
 */
export async function pauseEnrolmentAction(input: unknown) {
  return runPayment(pauseEnrolment, input, (v) => [v.enrolmentId], false);
}

/** Issue #123: a new end date for a pause, longer or shorter. */
export async function changePauseEndAction(input: unknown) {
  return runPayment(changePauseEnd, input, (v) => [v.enrolmentId]);
}

/** Issue #123: cancel a pause (it stays in the list as cancelled). */
export async function cancelPauseAction(input: unknown) {
  return runPayment(cancelPause, input, (v) => [v.enrolmentId]);
}

/** Issue #123: end a pause today (the student is expected again from today). */
export async function endPauseTodayAction(input: unknown) {
  return runPayment(endPauseToday, input, (v) => [v.enrolmentId]);
}

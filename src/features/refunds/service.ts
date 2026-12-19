// Refund flow of an enrolment (issue #121, slice A; architecture.md §4 "Migrated: refunds,
// transfers, pauses and follow-up tasks"). Rules:
// - Who: sales may only REQUEST a refund (AC5); the owner, branch managers and accountants request
//   too. Who decides (approve or reject) is refunds.approve_roles while refunds.approval_required
//   is on (default owner and branch manager) and refunds.record_roles when it is off (default also
//   the accountant). HR and teachers are refused (403, audited) before anything is looked up; an
//   enrolment or refund of another branch or center is `not_found`. The database checks it all
//   again (refund_request_role, refund_decide_role, refund_self_approval).
// - AC1: the form shows paid, sessions used and left and proposes an amount (proposeRefund:
//   unused sessions x agreed price per session, rounded per row 33; months: the unused days'
//   price, defaults row 130). Staff may change it; the reason is always required.
// - AC2: approving records the refund with method and date, the balance changes, and an ending
//   refund ends the enrolment (finished) and closes its class places (app_enrolment_end). A partial
//   refund keeps the enrolment active.
// - AC3: the database queues the `refund_recorded` commission request on approval; nothing here.
// - AC4: when the ending refund leaves the student with no other active enrolment, whoever may
//   edit the student is asked whether the student has left, with a leaving reason (markStudentLeft).
// - AC6: audit entries refund.requested / approved / rejected (module) and student.updated.
// - Idempotency: the dialog's key; a repeat returns the first request (`replayed`).
import { and, eq, ne, sql } from "drizzle-orm";
import { course, enrolment, student, tenant, type PaymentMethod, type RefundStatus, type Tx } from "@/db";
import type { AuditRequest } from "@/lib/audit";
import { writeAudit } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings";
import { cleanNote, noteLength, startOfDayUtc } from "@/features/payments/form";
import {
  decideRefund,
  getRefund,
  getRefundProposal,
  getTuitionBreakdown,
  listEnrolmentRefunds,
  REFUND_DB_ERRORS as E,
  refundErrorFigures,
  requestRefund,
  type RefundLine,
  type RefundSuggestion,
  type TuitionBreakdown,
} from "@/modules/records";
import { decideRefundSchema, markStudentLeftSchema, REFUND_TEXT_MAX, refundProposalSchema, requestRefundSchema } from "./form";

export type RefundDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

export type RefundSettings = {
  approvalRequired: boolean;
  approveRoles: readonly string[];
  recordRoles: readonly string[];
  allowSelfApproval: boolean;
  timeZone: string;
  /** Today's calendar date in the tenant's time zone. */
  today: string;
};

/** The tenant's refund settings (defaults rows 115 and 122) and today's date. */
export async function readRefundSettings(tx: Tx, tenantId: string, now: Date = new Date()): Promise<RefundSettings> {
  const s = await getTenantSettings(tx, ["refunds.approval_required", "refunds.approve_roles", "refunds.record_roles", "refunds.allow_self_approval"]);
  const [t] = await tx.select({ timeZone: tenant.timeZone }).from(tenant).where(eq(tenant.id, tenantId));
  const timeZone = t?.timeZone ?? "Asia/Ho_Chi_Minh";
  return {
    approvalRequired: s["refunds.approval_required"],
    approveRoles: s["refunds.approve_roles"],
    recordRoles: s["refunds.record_roles"],
    allowSelfApproval: s["refunds.allow_self_approval"],
    timeZone,
    today: todayIn(timeZone, now),
  };
}

/** Whether the user may ask for a refund at a branch: tuition write there (owner, branch manager, accountant, sales). */
export function canRequestRefund(ctx: PermissionContext, branchId: string): boolean {
  return can(ctx, "write", "tuition", branchId);
}

/** Whether a refund requested by this user is recorded at once: approval off and a recording role. */
export function recordsAtOnce(ctx: PermissionContext, branchId: string, s: Pick<RefundSettings, "approvalRequired" | "recordRoles">): boolean {
  return canRequestRefund(ctx, branchId) && !s.approvalRequired && s.recordRoles.includes(ctx.role);
}

/** Whether the user may decide refunds at a branch (the screens use it to offer the buttons). */
export function canDecideRefunds(ctx: PermissionContext, branchId: string, s: Pick<RefundSettings, "approvalRequired" | "approveRoles" | "recordRoles">): boolean {
  return can(ctx, "write", "tuition", branchId) && (s.approvalRequired ? s.approveRoles : s.recordRoles).includes(ctx.role);
}

const entity = (id?: string) => ({ entity: { type: "enrolment" as const, id } });

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const FIELD_NAMES: Record<string, string> = {
  amountVnd: "amount",
  priceReleasedVnd: "released",
  sessionsReturned: "sessions",
  effectiveOn: "effectiveOn",
  paidOn: "paidOn",
  method: "method",
  reason: "reason",
  note: "note",
};

function invalid(error: { issues: { path: PropertyKey[]; message: string }[] }) {
  const fields: Record<string, ErrorCode> = {};
  for (const i of error.issues) {
    const key = FIELD_NAMES[String(i.path[0] ?? "")] ?? String(i.path[0] ?? "");
    if (!fields[key] && /^(refunds\.[a-z_]+|validation\.[a-z_]+)$/.test(i.message)) fields[key] = i.message as ErrorCode;
  }
  return fail("validation.invalid", { fields });
}

/** The reason or note as stored, or the field error code. */
function cleanText(raw: string | null | undefined, requiredCode: ErrorCode | null): { ok: true; text: string | null } | { ok: false; code: ErrorCode } {
  const t = cleanNote(raw);
  if (t === null) return requiredCode ? { ok: false, code: requiredCode } : { ok: true, text: null };
  if (noteLength(t) > REFUND_TEXT_MAX) return { ok: false, code: "validation.too_long" };
  return { ok: true, text: t };
}

/** Database errors of the refund functions as answers. Throws ForbiddenError for a refused role. */
function mapRefundError(err: unknown, refuse: () => ForbiddenError, ctx: { approve?: boolean } = {}): Result<never> | null {
  const c = pgError(err);
  const figures = refundErrorFigures(err);
  switch (c.constraint_name) {
    case E.requestRole:
    case E.decideRole:
      throw refuse();
    case E.selfApproval:
      return fail("refunds.self_approval");
    case E.enrolmentNotFound:
    case E.notFound:
      return fail("not_found");
    case E.alreadyDecided:
      return fail("refunds.already_decided");
    case E.decisionNote:
      return fail("validation.invalid", { fields: { note: ctx.approve === false ? "refunds.note_required" : "validation.too_long" } });
    case E.effect:
      return fail("refunds.no_effect");
    case E.reason:
      return fail("validation.invalid", { fields: { reason: "refunds.reason_required" } });
    case E.amountExceedsPaid:
      return fail("refunds.amount_exceeds_paid", figures.paidVnd !== undefined ? { meta: { paidVnd: Math.max(figures.paidVnd, 0) } } : {});
    case E.releaseExceedsDue:
      return figures.dueVnd !== undefined ? fail("refunds.release_exceeds_due", { meta: { dueVnd: Math.max(figures.dueVnd, 0) } }) : fail("refunds.release_exceeds_due_plain");
    case E.notActive:
      return fail("refunds.not_active");
    case E.method:
    case E.approvedCheck:
      return fail("validation.invalid", { fields: { method: "validation.required" } });
    case E.paidAt:
      return fail("validation.invalid", { fields: { paidOn: "refunds.date_in_future" } });
    case E.amount:
      return fail("validation.invalid", { fields: { amount: "refunds.invalid_amount" } });
    case E.released:
      return fail("validation.invalid", { fields: { released: "refunds.invalid_amount" } });
    case E.sessionsReturned:
      return fail("validation.invalid", { fields: { sessions: "refunds.invalid_amount" } });
    case E.idempotencyMismatch:
      return fail("idempotency.mismatch");
  }
  // Ending the enrolment removes roster places; attendance already taken on them blocks it.
  if (c.code === "23503") return fail("refunds.attendance_conflict");
  if (c.code === "42501") throw refuse();
  return null;
}

export type RefundRequested = {
  refundId: string;
  /** `approved` when recorded at once (approval off and a recording role). */
  status: "requested" | "approved" | "rejected";
  balanceVnd: number | null;
  /** A repeat of an earlier request with the same key (double click, resend). */
  replayed: boolean;
};

/** Requests a refund, or records it at once when the center needs no approval and the user may record (AC1, AC2, AC5, AC6). */
export async function requestEnrolmentRefund(deps: RefundDeps, ctx: PermissionContext, raw: unknown): Promise<Result<RefundRequested>> {
  // AC5: HR and teachers are refused before anything is looked up.
  authorize(ctx, "write", "tuition", null, entity());
  const parsed = requestRefundSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const reason = cleanText(input.reason, "refunds.reason_required");
  if (!reason.ok) return fail("validation.invalid", { fields: { reason: reason.code } });
  const { tx } = deps;
  const enrolmentId = input.enrolmentId.toLowerCase();

  const [e] = await tx.select({ id: enrolment.id, branchId: enrolment.branchId }).from(enrolment).where(eq(enrolment.id, enrolmentId));
  if (!e) return fail("not_found");
  authorize(ctx, "write", "tuition", e.branchId, entity(e.id));
  const refuse = () => new ForbiddenError({ ctx, action: "write", resource: "tuition", branchId: e.branchId, reason: "role", entity: { type: "enrolment", id: e.id } });
  const now = deps.now?.() ?? new Date();
  const settings = await readRefundSettings(tx, ctx.tenantId, now);
  if (input.effectiveOn > settings.today) return fail("validation.invalid", { fields: { effectiveOn: "refunds.effective_in_future" } });
  if (input.paidOn && input.paidOn > settings.today) return fail("validation.invalid", { fields: { paidOn: "refunds.date_in_future" } });
  if ((input.method && !input.paidOn) || (!input.method && input.paidOn)) {
    return fail("validation.invalid", { fields: input.method ? { paidOn: "validation.required" } : { method: "validation.required" } });
  }
  if (recordsAtOnce(ctx, e.branchId, settings) && !input.method) return fail("validation.invalid", { fields: { method: "validation.required" } });

  const call = () =>
    tx.transaction((sp) =>
      requestRefund(
        sp,
        {
          enrolmentId: e.id,
          amountVnd: input.amountVnd,
          priceReleasedVnd: input.priceReleasedVnd,
          sessionsReturned: input.sessionsReturned,
          endsEnrolment: input.endsEnrolment,
          effectiveOn: input.effectiveOn,
          reason: reason.text!,
          method: (input.method ?? null) as PaymentMethod | null,
          paidAt: input.paidOn ? startOfDayUtc(input.paidOn, settings.timeZone) : null,
          idempotencyKey: input.idempotencyKey.toLowerCase(),
        },
        deps.request,
      ),
    );
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await call();
      return ok({ refundId: r.refundId, status: r.status, balanceVnd: r.balanceVnd, replayed: r.replayed });
    } catch (err) {
      // A concurrent request with the same key won: one retry returns its result.
      if (pgError(err).constraint_name === E.idempotencyRace) {
        if (attempt === 0) continue;
        return fail("idempotency.mismatch");
      }
      const mapped = mapRefundError(err, refuse);
      if (mapped) return mapped;
      throw err;
    }
  }
}

export type RefundDecided = {
  refundId: string;
  enrolmentId: string;
  status: "approved" | "rejected";
  endsEnrolment: boolean;
  balanceVnd: number | null;
};

/** Approves (records) or rejects a requested refund (AC2, AC5, AC6). */
export async function decideEnrolmentRefund(deps: RefundDeps, ctx: PermissionContext, raw: unknown): Promise<Result<RefundDecided>> {
  authorize(ctx, "write", "tuition", null, entity());
  const parsed = decideRefundSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const note = cleanText(input.note, input.approve ? null : "refunds.note_required");
  if (!note.ok) return fail("validation.invalid", { fields: { note: note.code } });
  const { tx } = deps;
  const r = await getRefund(tx, input.refundId.toLowerCase());
  if (!r) return fail("not_found");
  authorize(ctx, "write", "tuition", r.branchId, entity(r.enrolmentId));
  const refuse = () => new ForbiddenError({ ctx, action: "write", resource: "tuition", branchId: r.branchId, reason: "role", entity: { type: "enrolment", id: r.enrolmentId } });
  const settings = await readRefundSettings(tx, ctx.tenantId, deps.now?.() ?? new Date());
  if (!canDecideRefunds(ctx, r.branchId, settings)) throw refuse();
  if (input.paidOn && input.paidOn > settings.today) return fail("validation.invalid", { fields: { paidOn: "refunds.date_in_future" } });

  try {
    const d = await tx.transaction((sp) =>
      decideRefund(
        sp,
        {
          refundId: r.id,
          approve: input.approve,
          method: (input.method ?? null) as PaymentMethod | null,
          paidAt: input.paidOn ? startOfDayUtc(input.paidOn, settings.timeZone) : null,
          note: note.text,
        },
        deps.request,
      ),
    );
    return ok({ refundId: d.refundId, enrolmentId: d.enrolmentId, status: d.status, endsEnrolment: d.endsEnrolment, balanceVnd: d.balanceVnd });
  } catch (err) {
    const mapped = mapRefundError(err, refuse, { approve: input.approve });
    if (mapped) return mapped;
    throw err;
  }
}

/** The proposal for another effective date (the form's "recalculate"); finance roles only, else null. */
export async function proposeEnrolmentRefund(deps: RefundDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ proposal: RefundSuggestion | null }>> {
  authorize(ctx, "write", "tuition", null, entity());
  const parsed = refundProposalSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { tx } = deps;
  const enrolmentId = parsed.data.enrolmentId.toLowerCase();
  const [e] = await tx.select({ id: enrolment.id, branchId: enrolment.branchId }).from(enrolment).where(eq(enrolment.id, enrolmentId));
  if (!e) return fail("not_found");
  authorize(ctx, "write", "tuition", e.branchId, entity(e.id));
  const settings = await readRefundSettings(tx, ctx.tenantId, deps.now?.() ?? new Date());
  if (parsed.data.effectiveOn > settings.today) return fail("validation.invalid", { fields: { effectiveOn: "refunds.effective_in_future" } });
  const breakdown = (await getTuitionBreakdown(tx, [e.id])).get(e.id);
  if (!breakdown) return fail("not_found");
  const refunds = await listEnrolmentRefunds(tx, e.id);
  const proposal = await getRefundProposal(tx, ctx, {
    enrolmentId: e.id,
    branchId: e.branchId,
    effectiveOn: parsed.data.effectiveOn,
    breakdown,
    sessionsReturnedBefore: sessionsReturnedOf(refunds),
  });
  return ok({ proposal });
}

/** Sessions given back by approved refunds. */
export function sessionsReturnedOf(refunds: readonly Pick<RefundLine, "status" | "sessionsReturned">[]): number {
  return refunds.filter((r) => r.status === "approved").reduce((n, r) => n + (r.sessionsReturned ?? 0), 0);
}

// ---------------------------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------------------------

export type RefundItem = {
  id: string;
  status: RefundStatus;
  amountVnd: number;
  releasedVnd: number;
  sessionsReturned: number | null;
  endsEnrolment: boolean;
  effectiveOn: string;
  reason: string;
  method: PaymentMethod | null;
  /** Calendar date the money goes (went) back, tenant time zone. */
  paidOn: string | null;
  requestedByName: string | null;
  requestedOn: string;
  decidedByName: string | null;
  decidedOn: string | null;
  decisionNote: string | null;
  /** The user may approve or reject (the buttons are offered). */
  canDecide: boolean;
  /** The user asked for this refund and the center does not let them approve it: only reject is offered. */
  approveBlockedSelf: boolean;
};

export type LeavePrompt =
  | { kind: "prompt"; studentId: string; version: number }
  | { kind: "ask_manager" };

export type RefundScreen = {
  settings: RefundSettings;
  canRequest: boolean;
  /** The request is recorded at once (the form then needs method and date). */
  recordsAtOnce: boolean;
  billingUnit: "sessions" | "months";
  sessionsPurchased: number | null;
  breakdown: TuitionBreakdown;
  /** As of today; null for sales (no finance figures) and without a price. */
  proposal: RefundSuggestion | null;
  sessionsReturned: number;
  items: RefundItem[];
  /** The enrolment was ended by an approved refund (screens show "Đã hoàn học phí"). */
  endedByRefund: boolean;
  leave: LeavePrompt | null;
};

/** What the refund card of an enrolment shows; null when the enrolment is not readable. */
export async function getRefundScreen(
  tx: Tx,
  ctx: PermissionContext,
  e: { id: string; branchId: string; studentId: string; status: string },
  now: Date = new Date(),
): Promise<RefundScreen | null> {
  const breakdown = (await getTuitionBreakdown(tx, [e.id])).get(e.id);
  if (!breakdown) return null;
  const settings = await readRefundSettings(tx, ctx.tenantId, now);
  const [c] = await tx
    .select({ billingUnit: course.billingUnit, sessionCount: course.sessionCount, sessionsPurchased: enrolment.sessionsPurchased })
    .from(enrolment)
    .innerJoin(course, and(eq(course.tenantId, enrolment.tenantId), eq(course.id, enrolment.courseId)))
    .where(eq(enrolment.id, e.id));
  const lines = await listEnrolmentRefunds(tx, e.id);
  const returned = sessionsReturnedOf(lines);
  const proposal = e.status === "active"
    ? await getRefundProposal(tx, ctx, { enrolmentId: e.id, branchId: e.branchId, effectiveOn: settings.today, breakdown, sessionsReturnedBefore: returned })
    : null;
  const toDay = (d: Date) => todayIn(settings.timeZone, d);
  const decide = canDecideRefunds(ctx, e.branchId, settings);
  const items: RefundItem[] = lines.map((l) => {
    const self = l.requestedBy === ctx.userId;
    return {
      id: l.id,
      status: l.status,
      amountVnd: l.amountVnd,
      releasedVnd: l.priceReleasedVnd,
      sessionsReturned: l.sessionsReturned,
      endsEnrolment: l.endsEnrolment,
      effectiveOn: l.effectiveOn,
      reason: l.reason,
      method: l.method,
      paidOn: l.paidAt ? toDay(l.paidAt) : null,
      requestedByName: l.requestedByName,
      requestedOn: toDay(l.createdAt),
      decidedByName: l.decidedByName,
      decidedOn: l.decidedAt ? toDay(l.decidedAt) : null,
      decisionNote: l.decisionNote,
      canDecide: l.status === "requested" && decide,
      approveBlockedSelf: l.status === "requested" && decide && self && settings.approvalRequired && !settings.allowSelfApproval,
    };
  });
  const endedByRefund = e.status !== "active" && lines.some((l) => l.status === "approved" && l.endsEnrolment);
  return {
    settings,
    canRequest: canRequestRefund(ctx, e.branchId),
    recordsAtOnce: recordsAtOnce(ctx, e.branchId, settings),
    billingUnit: c?.billingUnit ?? "sessions",
    sessionsPurchased: c?.billingUnit === "sessions" ? (c.sessionsPurchased ?? c.sessionCount ?? null) : null,
    breakdown,
    proposal,
    sessionsReturned: returned,
    items,
    endedByRefund,
    leave: endedByRefund ? await leaveQuestion(tx, ctx, e) : null,
  };
}

/** AC4: the student has no other active enrolment and is not marked as left: ask (or ask a manager). */
async function leaveQuestion(tx: Tx, ctx: PermissionContext, e: { id: string; studentId: string }): Promise<LeavePrompt | null> {
  const [s] = await tx.select({ id: student.id, status: student.status, branchId: student.branchId, version: student.version }).from(student).where(eq(student.id, e.studentId));
  if (!s || s.status === "left") return null;
  const others = await tx
    .select({ id: enrolment.id })
    .from(enrolment)
    .where(and(eq(enrolment.studentId, e.studentId), eq(enrolment.status, "active"), ne(enrolment.id, e.id)))
    .limit(1);
  if (others.length > 0) return null;
  return can(ctx, "write", "students", s.branchId) ? { kind: "prompt", studentId: s.id, version: s.version } : { kind: "ask_manager" };
}

// ---------------------------------------------------------------------------------------------
// AC4: the student has left
// ---------------------------------------------------------------------------------------------

/**
 * Marks a student as having left, with the leaving reason (status `left`, `leaving_reason`,
 * `leaving_note`), after the refund ended their last active enrolment. Needs the right to edit
 * the student (owner, branch manager, sales of the branch); the accountant is asked to hand over to
 * a manager (`ask_manager`). Optimistic: `version` must match. Audit: student.updated (status).
 */
export async function markStudentLeft(deps: RefundDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ studentId: string }>> {
  authorize(ctx, "write", "students", null, { entity: { type: "student" } });
  const parsed = markStudentLeftSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const note = cleanText(input.note, null);
  if (!note.ok) return fail("validation.invalid", { fields: { note: note.code } });
  const { tx } = deps;
  const studentId = input.studentId.toLowerCase();
  const [s] = await tx.select().from(student).where(eq(student.id, studentId));
  if (!s) return fail("not_found");
  authorize(ctx, "write", "students", s.branchId, { entity: { type: "student", id: s.id } });
  if (s.version !== input.version) return fail("conflict.stale");
  const active = await tx.select({ id: enrolment.id }).from(enrolment).where(and(eq(enrolment.studentId, s.id), eq(enrolment.status, "active"))).limit(1);
  if (active.length > 0) return fail("refunds.student_still_enrolled");
  if (s.status === "left") return ok({ studentId: s.id });
  const updated = await tx
    .update(student)
    .set({ status: "left", leavingReason: input.leavingReason, leavingNote: note.text, version: s.version + 1 })
    .where(and(eq(student.id, s.id), eq(student.version, input.version)))
    .returning({ id: student.id });
  if (updated.length === 0) return fail("conflict.stale");
  await writeAudit(tx, {
    action: "student.updated",
    entityType: "student",
    entityId: s.id,
    branchId: s.branchId,
    metadata: { fields: ["status", "leavingReason", "leavingNote"], previousMasked: null, currentMasked: null, statusFrom: s.status, statusTo: "left" },
    request: deps.request,
  });
  return ok({ studentId: s.id });
}

// ---------------------------------------------------------------------------------------------
// Waiting refunds across enrolments (issue #163: the owner's approvals inbox)
// ---------------------------------------------------------------------------------------------

/** Most waiting refunds one call returns. */
export const MAX_PENDING_REFUNDS = 50;

export type PendingRefundItem = {
  id: string;
  version: number;
  enrolmentId: string;
  branchId: string;
  branchName: string;
  studentName: string;
  courseName: string;
  amountVnd: number;
  sessionsReturned: number | null;
  endsEnrolment: boolean;
  /** Calendar date (tenant time zone). */
  effectiveOn: string;
  /** Staff-only free text: never in the audit log, the portal or a message. */
  reason: string;
  requestedByName: string | null;
  /** ISO, UTC. */
  requestedAt: string;
  /** The caller may approve or reject at the branch (role and the center's refund settings). */
  canDecide: boolean;
  /** The caller asked for it and the center does not let them approve it: only reject is offered. */
  approveBlockedSelf: boolean;
};

type PendingRefundRow = {
  id: string;
  version: number;
  enrolment_id: string;
  branch_id: string;
  branch_name: string;
  student_name: string;
  course_name: string;
  amount_vnd: string | number;
  sessions_returned: number | null;
  ends_enrolment: boolean;
  effective_on: string;
  reason: string;
  requested_by: string;
  requested_by_name: string | null;
  requested_at: string;
};

/**
 * Refunds waiting for a decision at the caller's branches, oldest first (one statement; the
 * refund_tenant_branch_status_idx index), up to `limit` (default and largest MAX_PENDING_REFUNDS), with the total
 * waiting. Read-only. The tuition roles read (HR and teachers get an audited 403 before anything is looked up);
 * `canDecide` per row follows the center's settings. `refundId` narrows to one refund (the decision screen);
 * `branchId` to one branch of the caller's.
 */
export async function listPendingRefunds(
  deps: RefundDeps,
  ctx: PermissionContext,
  raw: { branchId?: string | null; refundId?: string | null; limit?: number } = {},
): Promise<Result<{ items: PendingRefundItem[]; total: number }>> {
  authorize(ctx, "read", "tuition", null, entity());
  const { tx } = deps;
  const branchId = raw.branchId ? raw.branchId.toLowerCase() : null;
  if (branchId) authorize(ctx, "read", "tuition", branchId, entity());
  if (raw.refundId && !/^[0-9a-f-]{36}$/i.test(raw.refundId)) return fail("validation.invalid");
  if (raw.branchId && !/^[0-9a-f-]{36}$/i.test(raw.branchId)) return fail("validation.invalid");
  const limit = Math.min(Math.max(Math.trunc(raw.limit ?? MAX_PENDING_REFUNDS), 1), MAX_PENDING_REFUNDS);
  const branchIds = branchId ? [branchId] : allowedBranchIdsFor(ctx, "read", "tuition");
  if (branchIds.length === 0) return ok({ items: [], total: 0 });
  const branchList = sql`any(${`{${branchIds.join(",")}}`}::uuid[])`;
  const one = raw.refundId ? sql`and r.id = ${raw.refundId.toLowerCase()}::uuid` : sql``;
  const rows = (await tx.execute(sql`
    select r.id::text, r.version::int as version, r.enrolment_id::text, r.branch_id::text, b.name as branch_name,
           s.full_name as student_name, c.name as course_name, r.amount_vnd, r.sessions_returned::int as sessions_returned,
           r.ends_enrolment, r.effective_on::text as effective_on, r.reason, r.requested_by::text, u.full_name as requested_by_name,
           to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as requested_at
      from refund r
      join enrolment e on e.tenant_id = r.tenant_id and e.id = r.enrolment_id
      join student s on s.tenant_id = e.tenant_id and s.id = e.student_id
      join course c on c.tenant_id = e.tenant_id and c.id = e.course_id
      join branch b on b.tenant_id = r.tenant_id and b.id = r.branch_id
      left join app_user u on u.tenant_id = r.tenant_id and u.id = r.requested_by
     where r.tenant_id = ${ctx.tenantId}::uuid and r.status = 'requested' and r.branch_id = ${branchList} ${one}
     order by r.created_at asc, r.id asc
     limit ${limit}`)) as unknown as PendingRefundRow[];
  const [count] = (await tx.execute(sql`
    select count(*)::int as n from refund r
     where r.tenant_id = ${ctx.tenantId}::uuid and r.status = 'requested' and r.branch_id = ${branchList}`)) as unknown as { n: number }[];
  const settings = await readRefundSettings(tx, ctx.tenantId, deps.now?.() ?? new Date());
  const items = rows.map<PendingRefundItem>((r) => {
    const decide = canDecideRefunds(ctx, r.branch_id, settings);
    return {
      id: r.id,
      version: r.version,
      enrolmentId: r.enrolment_id,
      branchId: r.branch_id,
      branchName: r.branch_name,
      studentName: r.student_name,
      courseName: r.course_name,
      amountVnd: Number(r.amount_vnd),
      sessionsReturned: r.sessions_returned,
      endsEnrolment: r.ends_enrolment,
      effectiveOn: r.effective_on,
      reason: r.reason,
      requestedByName: r.requested_by_name,
      requestedAt: r.requested_at,
      canDecide: decide,
      approveBlockedSelf: decide && r.requested_by === ctx.userId && settings.approvalRequired && !settings.allowSelfApproval,
    };
  });
  return ok({ items, total: count?.n ?? 0 });
}

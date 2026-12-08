// Transfer of an enrolment to another course or branch (issue #122, slice A; architecture.md §4
// "Migrated: refunds, transfers, pauses and follow-up tasks" and "Migrated: transfers as of their
// date"). Rules:
// - Who (AC5): the owner, or a branch manager holding the old branch and, for a branch transfer,
//   the new one (permission map `transfers`, checked at both branches here; the database checks
//   again: transfer_role). Sales, HR, teachers and the accountant get 403 (audited by
//   handleStaffAction) before anything is looked up; the accountant only views the "transferred
//   from / to" lines. An enrolment of another branch or center is `not_found`.
// - AC1: the form proposes the price released and the money carried (the refund model as of the
//   transfer date, with the carry limit as "paid"; defaults rows 11, 130, 134). Staff may change
//   both; the form caps them, the database checks the caps. It shows what the new enrolment costs
//   (price - carried) and what the old one is left with (defaults row 123: not 0 needs a tick).
// - AC2, AC3: one call to app_transfer_enrolment per confirmation (idempotency key, ADR 0007): the
//   old enrolment ends (finished, the day before), its class places close, a new enrolment starts
//   with the carried money and its own price, the student's branch (and lead) follows a branch
//   transfer. The price is the course fee at the new branch; another price is the owner's.
//   Promotions on a transfer are out of scope.
// - AC4: when the old enrolment had a class place on the transfer date, the answer says so and the
//   screen offers the classes of the new course (placement uses addStudentsToClass, #39, with its
//   own rights and audit).
// - Dates (defaults rows 134, 135): the transfer date is today or earlier; the new enrolment
//   starts on or after the transfer date (form and server; the database does not check it).
import { and, asc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { branch, classEnrolment, course, courseBranch, courseFee, enrolment, schoolClass, transfer, type BillingUnit, type TransferKind, type Tx } from "@/db";
import type { AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { allowedBranchIdsFor, authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/features/students/service";
import { cleanNote } from "@/features/payments/form";
import { sessionsReturnedOf } from "@/features/refunds/service";
import {
  getTransferProposal,
  getTuitionBreakdown,
  listEnrolmentRefunds,
  readTransferLinks,
  TRANSFER_DB_ERRORS as E,
  refundErrorFigures,
  transferBalances,
  transferEnrolment,
  transferTodayOf,
  type TransferLinks,
  type TransferSuggestion,
  type TuitionBreakdown,
} from "@/modules/records";
import { placementClassesSchema, transferEnrolmentSchema, transferProposalSchema, TRANSFER_REASON_MAX } from "./form";
import { noteLength } from "@/features/payments/form";

export type TransferDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

const entity = (id?: string) => ({ entity: { type: "enrolment" as const, id } });

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const FIELD_NAMES: Record<string, string> = {
  courseId: "courseId",
  toBranchId: "toBranchId",
  transferOn: "transferOn",
  startDate: "startDate",
  sessionsPurchased: "sessionsPurchased",
  agreedPriceVnd: "price",
  amountCarriedVnd: "carried",
  priceReleasedVnd: "released",
  sessionsCarried: "sessionsCarried",
  reason: "reason",
};

function invalid(error: { issues: { path: PropertyKey[]; message: string }[] }) {
  const fields: Record<string, ErrorCode> = {};
  for (const i of error.issues) {
    const key = FIELD_NAMES[String(i.path[0] ?? "")] ?? String(i.path[0] ?? "");
    if (!fields[key] && /^(transfers\.[a-z_]+|validation\.[a-z_]+)$/.test(i.message)) fields[key] = i.message as ErrorCode;
  }
  return fail("validation.invalid", { fields });
}

/** The database's refusals of a transfer, as answers. Throws ForbiddenError for a refused role. */
function mapTransferError(err: unknown, refuse: () => ForbiddenError): Result<never> | null {
  const c = pgError(err);
  const figures = refundErrorFigures(err);
  switch (c.constraint_name) {
    case E.role:
      throw refuse();
    case E.enrolmentNotFound:
      return fail("not_found");
    case E.notActive:
      return fail("transfers.not_active");
    case E.unchanged:
      return fail("transfers.unchanged");
    case E.courseNotOffered:
      return fail("transfers.course_not_offered");
    case E.carriedExceedsPaid:
      return figures.paidVnd !== undefined ? fail("transfers.carried_exceeds_paid", { meta: { paidVnd: Math.max(figures.paidVnd, 0) } }) : fail("transfers.carried_exceeds_paid_plain");
    case E.transferOn:
      return fail("validation.invalid", { fields: { transferOn: transferTodayOf(err) ? "transfers.date_in_future" : "transfers.invalid_date" } });
    case E.releaseExceedsDue:
      return figures.dueVnd !== undefined ? fail("transfers.release_exceeds_due", { meta: { dueVnd: Math.max(figures.dueVnd, 0) } }) : fail("transfers.release_exceeds_due_plain");
    case E.studentBranch:
      return fail("transfers.student_branch");
    case E.otherActive:
      return fail("transfers.other_active_enrolments");
    case E.priceRequired:
      return fail("validation.invalid", { fields: { price: "transfers.price_required" } });
    case E.priceListPrice:
    case E.priceFeeRequired:
    case E.priceOwnerOverride:
      return fail("validation.invalid", { fields: { price: "transfers.price_owner_only" } });
    case E.priceAmount:
      return fail("validation.invalid", { fields: { price: "transfers.invalid_price" } });
    case E.sessionsPurchased:
      return fail("validation.invalid", { fields: { sessionsPurchased: "transfers.invalid_amount" } });
    case E.sessionsCarried:
      return fail("validation.invalid", { fields: { sessionsCarried: "transfers.invalid_amount" } });
    case E.amount:
      return fail("validation.invalid", { fields: { carried: "transfers.invalid_amount" } });
    case E.released:
      return fail("validation.invalid", { fields: { released: "transfers.invalid_amount" } });
    case E.reason:
      return fail("validation.invalid", { fields: { reason: "validation.too_long" } });
    case E.idempotencyMismatch:
      return fail("idempotency.mismatch");
  }
  // Ending the old enrolment removes roster places that start on or after a back-dated date;
  // attendance already taken on them blocks it (23503): ask for a later date.
  if (c.code === "23503") return fail("transfers.attendance_conflict");
  if (c.code === "42501") throw refuse();
  return null;
}

export type TransferDone = {
  transferId: string;
  toEnrolmentId: string;
  toBranchId: string;
  toCourseId: string;
  kind: TransferKind;
  /** The new enrolment's first day. */
  startDate: string;
  /** A repeat of an earlier transfer with the same key (double click, resend). */
  replayed: boolean;
  fromBalanceVnd: number | null;
  toBalanceVnd: number | null;
  /** The old enrolment had a class place on the transfer date: offer a class of the new course (AC4). */
  wasInClass: boolean;
};

/** Transfers an enrolment to another course or branch (AC1 to AC5). */
export async function transferEnrolmentCommand(deps: TransferDeps, ctx: PermissionContext, raw: unknown): Promise<Result<TransferDone>> {
  // AC5: sales, HR, teachers and the accountant are refused before anything is looked up.
  authorize(ctx, "write", "transfers", null, entity());
  const parsed = transferEnrolmentSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const reason = cleanNote(input.reason);
  if (reason !== null && noteLength(reason) > TRANSFER_REASON_MAX) return fail("validation.invalid", { fields: { reason: "validation.too_long" } });
  const { tx } = deps;

  const fromId = input.enrolmentId.toLowerCase();
  const [e] = await tx
    .select({ id: enrolment.id, branchId: enrolment.branchId, courseId: enrolment.courseId, status: enrolment.status, studentId: enrolment.studentId })
    .from(enrolment)
    .where(eq(enrolment.id, fromId));
  if (!e) return fail("not_found");
  // Both branches are checked here (the database does the same: transfer_role).
  authorize(ctx, "write", "transfers", e.branchId, entity(e.id));
  const toBranchId = input.toBranchId.toLowerCase();
  if (toBranchId !== e.branchId) authorize(ctx, "write", "transfers", toBranchId, entity(e.id));
  const refuse = () => new ForbiddenError({ ctx, action: "write", resource: "transfers", branchId: e.branchId, reason: "role", entity: { type: "enrolment", id: e.id } });

  const { today } = await tenantToday(deps, ctx.tenantId);
  if (input.transferOn > today) return fail("validation.invalid", { fields: { transferOn: "transfers.date_in_future" } });
  if (input.startDate < input.transferOn) return fail("validation.invalid", { fields: { startDate: "transfers.start_before_transfer" } });

  // A repeat of a transfer already made (double click, resend): the database returns the first one
  // before it looks at the status, and the balances it would now see are the ones the transfer left.
  const key = input.idempotencyKey.toLowerCase();
  const [made] = await tx.select({ fromEnrolmentId: transfer.fromEnrolmentId }).from(transfer).where(eq(transfer.idempotencyKey, key));
  const replay = made?.fromEnrolmentId === e.id;
  if (e.status !== "active" && !replay) return fail("transfers.not_active");

  const [oldCourse] = await tx.select({ billingUnit: course.billingUnit }).from(course).where(eq(course.id, e.courseId));
  const [newCourse] = await tx.select({ billingUnit: course.billingUnit }).from(course).where(eq(course.id, input.courseId.toLowerCase()));
  if (!newCourse) return fail("transfers.course_not_offered");

  // A price other than the course fee at the new branch is the owner's (defaults row 21; the
  // database refuses it again: enrolment_price_fee_guard). Sending the fee itself is the same as none.
  let agreedPriceVnd = input.agreedPriceVnd;
  if (agreedPriceVnd !== null && ctx.role !== "owner") {
    const [fee] = await tx
      .select({ feeVnd: courseFee.feeVnd })
      .from(courseFee)
      .where(and(eq(courseFee.courseId, input.courseId.toLowerCase()), eq(courseFee.branchId, toBranchId)));
    if (!fee || fee.feeVnd !== agreedPriceVnd) return fail("validation.invalid", { fields: { price: "transfers.price_owner_only" } });
    agreedPriceVnd = null;
  }

  // Defaults row 123: a transfer that leaves the old enrolment owing or in credit needs a confirmation.
  const breakdown = (await getTuitionBreakdown(tx, [e.id])).get(e.id);
  if (!breakdown) return fail("not_found");
  const balances = transferBalances({
    dueVnd: breakdown.dueVnd,
    paidVnd: breakdown.paidVnd,
    releasedVnd: input.priceReleasedVnd,
    carriedVnd: input.amountCarriedVnd,
    newPriceVnd: null,
  });
  if (!replay && balances.fromBalanceVnd !== null && balances.fromBalanceVnd !== 0 && !input.confirmedBalance) {
    return fail("transfers.confirm_balance", { meta: { balanceVnd: balances.fromBalanceVnd } });
  }

  // AC4: a class place open on the transfer date, read before the transfer closes it.
  const places = await tx
    .select({ id: classEnrolment.id })
    .from(classEnrolment)
    .where(and(eq(classEnrolment.enrolmentId, e.id), lte(classEnrolment.joinedOn, input.transferOn), or(isNull(classEnrolment.leftOn), gte(classEnrolment.leftOn, input.transferOn))))
    .limit(1);

  const call = () =>
    tx.transaction((sp) =>
      transferEnrolment(
        sp,
        {
          fromEnrolmentId: e.id,
          toCourseId: input.courseId.toLowerCase(),
          toBranchId: toBranchId === e.branchId ? null : toBranchId,
          transferOn: input.transferOn,
          startDate: input.startDate,
          sessionsPurchased: newCourse.billingUnit === "sessions" ? input.sessionsPurchased : null,
          agreedPriceVnd,
          salespersonUserId: null,
          amountCarriedVnd: input.amountCarriedVnd,
          priceReleasedVnd: input.priceReleasedVnd,
          sessionsCarried: oldCourse?.billingUnit === "sessions" ? input.sessionsCarried : null,
          reason,
          idempotencyKey: key,
        },
        deps.request,
      ),
    );
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await call();
      return ok({
        transferId: r.transferId,
        toEnrolmentId: r.toEnrolmentId,
        toBranchId: r.toBranchId,
        toCourseId: input.courseId.toLowerCase(),
        kind: r.kind,
        startDate: input.startDate,
        replayed: r.replayed,
        fromBalanceVnd: r.fromBalanceVnd,
        toBalanceVnd: r.toBalanceVnd,
        wasInClass: !r.replayed && places.length > 0,
      });
    } catch (err) {
      // A concurrent call with the same key won: one retry returns its result.
      if (pgError(err).constraint_name === E.idempotencyRace) {
        if (attempt === 0) continue;
        return fail("idempotency.mismatch");
      }
      const mapped = mapTransferError(err, refuse);
      if (mapped) return mapped;
      throw err;
    }
  }
}

/** The proposal for another transfer date (the form's "recalculate"); owner and branch managers only. */
export async function proposeEnrolmentTransfer(deps: TransferDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ proposal: TransferSuggestion | null }>> {
  authorize(ctx, "write", "transfers", null, entity());
  const parsed = transferProposalSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { tx } = deps;
  const [e] = await tx.select({ id: enrolment.id, branchId: enrolment.branchId }).from(enrolment).where(eq(enrolment.id, parsed.data.enrolmentId.toLowerCase()));
  if (!e) return fail("not_found");
  authorize(ctx, "write", "transfers", e.branchId, entity(e.id));
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (parsed.data.transferOn > today) return fail("validation.invalid", { fields: { transferOn: "transfers.date_in_future" } });
  const breakdown = (await getTuitionBreakdown(tx, [e.id])).get(e.id);
  if (!breakdown) return fail("not_found");
  const refunds = await listEnrolmentRefunds(tx, e.id);
  const proposal = await getTransferProposal(tx, ctx, {
    enrolmentId: e.id,
    branchId: e.branchId,
    transferOn: parsed.data.transferOn,
    breakdown,
    sessionsReturnedBefore: sessionsReturnedOf(refunds),
  });
  return ok({ proposal });
}

export type PlacementClass = { id: string; code: string; name: string; startDate: string; plannedEndDate: string | null };

/** AC4: the classes of the new enrolment's course at its branch that take students (planned or open). */
export async function listPlacementClasses(deps: TransferDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ classes: PlacementClass[] }>> {
  authorize(ctx, "write", "classes", null, { entity: { type: "class" } });
  const parsed = placementClassesSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { tx } = deps;
  const [e] = await tx
    .select({ id: enrolment.id, branchId: enrolment.branchId, courseId: enrolment.courseId })
    .from(enrolment)
    .where(eq(enrolment.id, parsed.data.enrolmentId.toLowerCase()));
  if (!e) return fail("not_found");
  authorize(ctx, "write", "classes", e.branchId, { entity: { type: "enrolment", id: e.id } });
  const classes = await tx
    .select({ id: schoolClass.id, code: schoolClass.code, name: schoolClass.name, startDate: schoolClass.startDate, plannedEndDate: schoolClass.plannedEndDate })
    .from(schoolClass)
    .where(and(eq(schoolClass.branchId, e.branchId), eq(schoolClass.courseId, e.courseId), inArray(schoolClass.status, ["planned", "open"])))
    .orderBy(asc(schoolClass.name), asc(schoolClass.id));
  return ok({ classes });
}

// ---------------------------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------------------------

export type TransferCourseOption = { id: string; name: string; level: string | null; billingUnit: BillingUnit; length: number; feeVnd: number | null };
export type TransferBranchOption = { id: string; name: string; courses: TransferCourseOption[] };

export type TransferScreen = {
  /** The user may transfer this enrolment (owner, or manager of the branch; the enrolment is active). */
  canTransfer: boolean;
  /** Only the owner sets a price other than the fee. */
  canSetPrice: boolean;
  today: string;
  oldBillingUnit: BillingUnit;
  breakdown: TuitionBreakdown | null;
  /** As of today; null without finance figures or a price. */
  proposal: TransferSuggestion | null;
  /** The branch of the enrolment first, then the other branches the user may transfer to. */
  branches: TransferBranchOption[];
  /** The transfer lines (old branch: `transfer`; new branch: the `in` row, tuition roles). */
  links: TransferLinks;
  /** The user may open the new enrolment of a transfer out (a right at its branch). */
  outLinkable: boolean;
  /** The enrolment ended by a transfer: screens show "Đã chuyển". */
  endedByTransfer: boolean;
  /** The branch of the enrolment (the screen tells a course transfer from a branch transfer). */
  branchId: string;
  currentCourseId: string;
};

/** What the transfer card of an enrolment shows; null when the user may not see transfers here. */
export async function getTransferScreen(
  deps: TransferDeps,
  ctx: PermissionContext,
  enrolmentRow: { id: string; branchId: string; status: string },
): Promise<TransferScreen | null> {
  // The read-only "transferred from / to" lines go to every role that reads tuition here (sales
  // included, defaults row 135); the buttons stay with transfers.write below.
  if (!can(ctx, "read", "transfers", enrolmentRow.branchId) && !can(ctx, "read", "tuition", enrolmentRow.branchId)) return null;
  const { tx } = deps;
  const [found] = await tx.select({ courseId: enrolment.courseId }).from(enrolment).where(eq(enrolment.id, enrolmentRow.id));
  if (!found) return null;
  const e = { ...enrolmentRow, courseId: found.courseId };
  const { today } = await tenantToday(deps, ctx.tenantId);
  const links = await readTransferLinks(tx, e.id);
  const [oldCourse] = await tx.select({ billingUnit: course.billingUnit }).from(course).where(eq(course.id, e.courseId));
  const base = {
    today,
    oldBillingUnit: (oldCourse?.billingUnit ?? "sessions") as BillingUnit,
    links,
    endedByTransfer: links.out !== null,
    outLinkable: links.out !== null && can(ctx, "read", "tuition", links.out.toBranchId),
    branchId: e.branchId,
    currentCourseId: e.courseId,
  };
  const canTransfer = e.status === "active" && can(ctx, "write", "transfers", e.branchId) && links.out === null;
  if (!canTransfer) return { ...base, canTransfer: false, canSetPrice: false, breakdown: null, proposal: null, branches: [] };

  const breakdown = (await getTuitionBreakdown(tx, [e.id])).get(e.id) ?? null;
  const refunds = await listEnrolmentRefunds(tx, e.id);
  const proposal = breakdown
    ? await getTransferProposal(tx, ctx, { enrolmentId: e.id, branchId: e.branchId, transferOn: today, breakdown, sessionsReturnedBefore: sessionsReturnedOf(refunds) })
    : null;
  const branchIds = allowedBranchIdsFor(ctx, "write", "transfers");
  const names = branchIds.length ? await tx.select({ id: branch.id, name: branch.name }).from(branch).where(inArray(branch.id, branchIds)) : [];
  const offers = branchIds.length
    ? await tx
        .select({
          branchId: courseBranch.branchId,
          id: course.id,
          name: course.name,
          level: course.level,
          billingUnit: course.billingUnit,
          sessionCount: course.sessionCount,
          monthCount: course.monthCount,
          feeVnd: courseFee.feeVnd,
        })
        .from(courseBranch)
        .innerJoin(course, and(eq(course.tenantId, courseBranch.tenantId), eq(course.id, courseBranch.courseId)))
        .leftJoin(courseFee, and(eq(courseFee.tenantId, courseBranch.tenantId), eq(courseFee.courseId, courseBranch.courseId), eq(courseFee.branchId, courseBranch.branchId)))
        .where(and(inArray(courseBranch.branchId, branchIds), eq(course.status, "active")))
        .orderBy(asc(course.name), asc(course.id))
    : [];
  const ordered = [e.branchId, ...branchIds.filter((id) => id !== e.branchId)];
  const branches: TransferBranchOption[] = ordered
    .map((id) => ({
      id,
      name: names.find((n) => n.id === id)?.name ?? "",
      courses: offers
        // A course transfer needs another course; a branch transfer may keep the course.
        .filter((o) => o.branchId === id && (id !== e.branchId || o.id !== e.courseId))
        .map((o) => ({ id: o.id, name: o.name, level: o.level, billingUnit: o.billingUnit, length: (o.billingUnit === "sessions" ? o.sessionCount : o.monthCount) ?? 0, feeVnd: o.feeVnd })),
    }))
    .filter((b) => b.name !== "");
  return { ...base, canTransfer: true, canSetPrice: ctx.role === "owner", breakdown, proposal, branches };
}

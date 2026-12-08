// Payment schedule of an enrolment (issue #83, slice A; architecture.md §4 "Migrated: payment
// schedule editing"). Rules:
// - Who (AC6, roles.md "Tuition & payments", permission map `tuition`): owner, branch managers,
//   accountants and sales of the enrolment's branch read and save it; HR and teachers are refused
//   (403) before anything is looked up; an enrolment of another branch or center is `not_found`.
//   The tenant setting payments.schedule_roles may narrow who saves (defaults row 46); the
//   database checks it again (42501), as it checks tuition rights at the branch.
// - AC1: without instalments the screen proposes one instalment of the whole agreed price due on
//   the start date (form.ts initialDrafts); nothing is stored until staff save.
// - AC2-AC3: checked in the form and again by app_replace_payment_schedule() (the only writer):
//   sum equal to the agreed price, at most payments.max_instalments (default 6), an instalment
//   with payments kept and not below what was paid. The sum error shows the difference.
// - AC4: app_payment_schedule_status() says `mismatch` when the agreed price changed since; the
//   screen warns. Since #84 (migration 0038) payments name no instalment and are still taken
//   while the schedule does not match; they are applied oldest instalment first once it does.
// - AC5: the save writes `payment_schedule.changed` (replacePaymentSchedule, same transaction).
// - Concurrency: the stamp the screen loaded; a stale save is `conflict.stale` (reload).
import { and, eq, inArray } from "drizzle-orm";
import { branch, course, enrolment, PAYMENT_SETTINGS, student, tenantSetting, type Tx } from "@/db";
import type { EnrolmentStatus } from "@/db/schema";
import type { AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import {
  getPaymentSchedule,
  PAYMENT_SCHEDULE_DB_ERRORS as E,
  paymentScheduleErrorFigures,
  replacePaymentSchedule,
  type PaymentSchedule,
} from "@/modules/records";
import { byDueDate, readMaxInstalments, readScheduleRoles, savePaymentScheduleSchema, sumMismatchMeta } from "./form";

export type PaymentScheduleDeps = { tx: Tx; request?: AuditRequest };

export type ScheduleSettings = { maxInstalments: number; scheduleRoles: readonly string[] };

/** The tenant's schedule settings (defaults row 46), as the database reads them. */
export async function readScheduleSettings(tx: Tx, tenantId: string): Promise<ScheduleSettings> {
  const rows = await tx
    .select({ key: tenantSetting.key, value: tenantSetting.value })
    .from(tenantSetting)
    .where(and(eq(tenantSetting.tenantId, tenantId), inArray(tenantSetting.key, [PAYMENT_SETTINGS.maxInstalments, PAYMENT_SETTINGS.scheduleRoles])));
  const value = (key: string) => rows.find((r) => r.key === key)?.value;
  return {
    maxInstalments: readMaxInstalments(value(PAYMENT_SETTINGS.maxInstalments)),
    scheduleRoles: readScheduleRoles(value(PAYMENT_SETTINGS.scheduleRoles)),
  };
}

/** Whether the user may save schedules at a branch: tuition write there and a schedule role. */
export function canEditSchedule(ctx: PermissionContext, branchId: string, settings: ScheduleSettings): boolean {
  return can(ctx, "write", "tuition", branchId) && settings.scheduleRoles.includes(ctx.role);
}

export type EnrolmentScheduleView = {
  enrolment: {
    id: string;
    studentId: string;
    studentName: string;
    studentCode: string;
    courseName: string;
    branchId: string;
    branchName: string;
    startDate: string;
    status: EnrolmentStatus;
    sessionsPurchased: number | null;
  };
  schedule: PaymentSchedule;
  maxInstalments: number;
  canEdit: boolean;
};

const entity = (id?: string) => ({ entity: { type: "enrolment" as const, id } });

/**
 * An enrolment with its payment schedule (AC5), or null when the enrolment is not one of
 * `studentId`'s in the user's branches (404). Throws ForbiddenError for roles without tuition
 * (403, checked before the lookup).
 */
export async function getEnrolmentSchedule(
  tx: Tx,
  ctx: PermissionContext,
  studentId: string,
  enrolmentId: string,
): Promise<EnrolmentScheduleView | null> {
  authorize(ctx, "read", "tuition", null, entity(enrolmentId));
  const [e] = await tx
    .select({
      id: enrolment.id,
      studentId: enrolment.studentId,
      studentName: student.fullName,
      studentCode: student.studentCode,
      courseName: course.name,
      branchId: enrolment.branchId,
      branchName: branch.name,
      startDate: enrolment.startDate,
      status: enrolment.status,
      sessionsPurchased: enrolment.sessionsPurchased,
    })
    .from(enrolment)
    .innerJoin(student, and(eq(student.tenantId, enrolment.tenantId), eq(student.id, enrolment.studentId)))
    .innerJoin(course, and(eq(course.tenantId, enrolment.tenantId), eq(course.id, enrolment.courseId)))
    .innerJoin(branch, and(eq(branch.tenantId, enrolment.tenantId), eq(branch.id, enrolment.branchId)))
    .where(and(eq(enrolment.id, enrolmentId), eq(enrolment.studentId, studentId)));
  // RLS already limits the row to the user's branches; the map is the second check.
  if (!e || !can(ctx, "read", "tuition", e.branchId)) return null;
  const schedule = await getPaymentSchedule(tx, e.id);
  if (!schedule) return null;
  const settings = await readScheduleSettings(tx, ctx.tenantId);
  return { enrolment: e, schedule, maxInstalments: settings.maxInstalments, canEdit: canEditSchedule(ctx, e.branchId, settings) };
}

/**
 * Payment schedules of a student's enrolments for the profile (AC5), by enrolment id. Only the
 * enrolments whose tuition the user may read (the database drops the others).
 */
export async function listEnrolmentSchedules(tx: Tx, ctx: PermissionContext, enrolments: readonly { id: string; branchId?: string }[]): Promise<Map<string, PaymentSchedule>> {
  const out = new Map<string, PaymentSchedule>();
  for (const e of enrolments) {
    if (e.branchId && !can(ctx, "read", "tuition", e.branchId)) continue;
    const s = await getPaymentSchedule(tx, e.id);
    if (s) out.set(e.id, s);
  }
  return out;
}

export type PaymentScheduleSaved = { stamp: string; changed: boolean };

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

function fieldErrors(error: { issues: { path: PropertyKey[]; message: string }[] }): ErrorCode {
  const codes = error.issues.map((i) => i.message).filter((m) => /^payment_schedule\.[a-z_]+$/.test(m));
  return (codes[0] as ErrorCode | undefined) ?? "validation.invalid";
}

/** Saves an enrolment's whole schedule (AC2-AC5). */
export async function savePaymentSchedule(
  deps: PaymentScheduleDeps,
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<PaymentScheduleSaved>> {
  // AC6: HR and teachers are refused before anything is looked up.
  authorize(ctx, "write", "tuition", null, entity());
  const parsed = savePaymentScheduleSchema.safeParse(raw);
  if (!parsed.success) {
    const code = fieldErrors(parsed.error);
    return fail(code, code === "payment_schedule.too_many" ? { meta: { max: (await readScheduleSettings(deps.tx, ctx.tenantId)).maxInstalments } } : {});
  }
  const input = parsed.data;
  const enrolmentId = input.enrolmentId.toLowerCase();
  const { tx } = deps;

  // Re-read the enrolment under RLS (another branch or center: not_found), then the branch check.
  const [e] = await tx.select({ id: enrolment.id, branchId: enrolment.branchId }).from(enrolment).where(eq(enrolment.id, enrolmentId));
  if (!e) return fail("not_found");
  authorize(ctx, "write", "tuition", e.branchId, entity(e.id));
  const settings = await readScheduleSettings(tx, ctx.tenantId);
  const refuse = () => new ForbiddenError({ ctx, action: "write", resource: "tuition", branchId: e.branchId, reason: "role", entity: { type: "enrolment", id: e.id } });
  if (!settings.scheduleRoles.includes(ctx.role)) throw refuse();
  if (input.instalments.length > settings.maxInstalments) {
    return fail("payment_schedule.too_many", { meta: { max: settings.maxInstalments } });
  }
  const instalments = byDueDate(input.instalments.map((i) => ({ ...i, id: i.id?.toLowerCase() ?? null })));

  try {
    // A savepoint: the database's refusals below answer an error code instead of failing the request.
    const saved = await tx.transaction((sp) => replacePaymentSchedule(sp, { enrolmentId: e.id, expectedStamp: input.stamp, instalments }, deps.request));
    return ok({ stamp: saved.stamp, changed: saved.added + saved.changed + saved.removed > 0 });
  } catch (err) {
    const c = pgError(err);
    const figures = paymentScheduleErrorFigures(err);
    switch (c.constraint_name) {
      case E.role:
        throw refuse();
      case E.enrolmentNotFound:
        return fail("not_found");
      case E.stale:
      case E.instalmentNotFound:
        return fail("conflict.stale");
      case E.maxInstalments:
        return fail("payment_schedule.too_many", { meta: { max: settings.maxInstalments } });
      case E.amount:
        return fail("payment_schedule.invalid_amount");
      case E.dueDate:
        return fail("payment_schedule.invalid_date");
      case E.noPrice:
        return fail("payment_schedule.no_price");
      case E.sumMismatch:
        if (figures.agreedPriceVnd !== undefined && figures.totalVnd !== undefined) {
          return fail("payment_schedule.sum_mismatch", { meta: sumMismatchMeta(figures.agreedPriceVnd, figures.totalVnd) });
        }
        return fail("payment_schedule.sum_mismatch_plain");
      case E.paidRemoved:
        return fail("payment_schedule.paid_removed");
      case E.belowPaid:
        return figures.paidVnd !== undefined ? fail("payment_schedule.below_paid_amount", { meta: { paidVnd: figures.paidVnd } }) : fail("payment_schedule.below_paid");
      case E.input:
      case E.dueDateOrder:
        return fail("validation.invalid");
    }
    // 42501 without our constraint: no tuition write right at the branch (policies).
    if (c.code === "42501") throw refuse();
    throw err;
  }
}

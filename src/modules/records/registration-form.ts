import "server-only";
import { sql } from "drizzle-orm";
import type {
  BillingUnit,
  EnrolmentStatus,
  GuardianRelationship,
  Tx,
} from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { todayIn } from "@/lib/format/date";
import { getTenantSetting } from "@/lib/settings/read";
import {
  buildRegistrationForm,
  type RegistrationForm,
  type RegistrationFormRow,
} from "./registration-form-model";

// Slice A registration form contract (issue #88, migration 0049; architecture.md §4 "Migrated:
// registration form"). The data comes from app_registration_form_detail() (SECURITY INVOKER):
// one row for a tuition reader of the enrolment's branch, none for HR, teachers, other branches
// or tenants. The pure mapping (quantity, discount, default schedule, blocked states) lives in
// registration-form-model.ts so it can be unit tested without a database.

export type { RegistrationForm } from "./registration-form-model";
export type { BillingUnit, EnrolmentStatus, GuardianRelationship };

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The form of one enrolment, or null when the context may not read it (HR, teacher, portal,
 * system: 403 after can(); another branch or tenant, a missing enrolment or an id that is not
 * a UUID: 404). The policy text is read when called, so an edit applies to forms opened afterwards.
 */
export async function getRegistrationForm(
  tx: Tx,
  enrolmentId: string,
): Promise<RegistrationForm | null> {
  if (!UUID_RE.test(enrolmentId)) return null;
  const [row] = (await tx.execute(
    sql`select * from app_registration_form_detail(${enrolmentId}::uuid)`,
  )) as unknown as RegistrationFormRow[];
  if (!row) return null;
  const policy = await getTenantSetting(tx, "registration_form.policy_text");
  return buildRegistrationForm(row, policy, todayIn(row.time_zone));
}

/**
 * Writes `registration_form.printed` for a form read with getRegistrationForm in the same
 * withTenant transaction (opening the print view is one print). Refuses a blocked form: nothing
 * is printed, nothing is written.
 */
export async function recordRegistrationFormPrint(
  tx: Tx,
  form: RegistrationForm,
  request?: AuditRequest,
): Promise<void> {
  if (form.blockedBy || !form.price)
    throw new Error(`registration form not printable: ${form.blockedBy}`);
  await writeAudit(tx, {
    action: "registration_form.printed",
    entityType: "enrolment",
    entityId: form.enrolmentId,
    branchId: form.branch.id,
    metadata: {
      studentId: form.student.id,
      priceRevision: form.price.revision,
      instalmentCount: form.schedule.isDefault
        ? 0
        : form.schedule.instalments.length,
      scheduleDefault: form.schedule.isDefault,
      policyPlaceholder: form.policy.isPlaceholder,
    },
    request,
  });
}

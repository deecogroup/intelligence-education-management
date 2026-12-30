// Which tables and columns the owner's data export contains (issue #181, ADR 0018,
// architecture.md §4 "Migrated: data export"). Owned by the architect: a new tenant table is
// classified here in the migration PR that creates it, and tests/db/data-export-tables.test.ts
// fails until it is (the suite discovers tables by their tenant_id column, like the tenancy suite).
//
// Rules (ADR 0018 §3):
// - `export`: one CSV per table, every column the app role may read except `omit`. Business
//   records, their history and the center's own configuration.
// - `exclude`: not in the export, with a reason. Secrets and sign-in machinery are always
//   excluded, whatever the owner's row security would allow (the owner context can read its own
//   `user_credential` row and sessions, for example).
// - A column whose name looks like a secret (SECRET_COLUMN_PATTERN) or whose type is bytea may
//   not be exported: put it in `omit` or exclude the table. The test checks this on the live
//   schema, so a secret column added later to an exported table fails CI.
// - `files`: columns holding a storage adapter key; the file itself goes into the ZIP under
//   `files/<table>/<row id>/<column>` (the column value stays in the CSV).
//
// Pure data: no I/O, importable by the job, the tests and the docs check.

/** Why a table is not exported. */
export const DATA_EXPORT_EXCLUDE_REASONS = [
  /** Password hashes, token hashes, one-time codes, sessions: never leave the system. */
  "secret",
  /** Sign-in attempts and code delivery logs (security records, hashed addresses). */
  "security_log",
  /** Platform directory, not the center's data. */
  "platform",
  /** Machinery of the app (counters, pointers, job bookkeeping, in-app notices, delivery of staff emails). */
  "internal",
  /** Kept by triggers or jobs from exported tables; recomputable, so left out. */
  "derived",
] as const;
export type DataExportExcludeReason = (typeof DATA_EXPORT_EXCLUDE_REASONS)[number];

export type DataExportTableRule =
  | {
      kind: "export";
      /** Columns left out of the CSV (must exist; checked by the test). */
      omit?: readonly string[];
      /** Columns holding a storage adapter key whose file is copied into the ZIP. */
      files?: readonly string[];
    }
  | { kind: "exclude"; reason: DataExportExcludeReason };

/**
 * A column name that looks like a secret. Exported tables may not have such a column unless it is
 * in `omit`. `key` and `code` are not in the list on purpose (storage keys, idempotency keys,
 * voucher and student codes are business data); one-time codes live in excluded tables.
 */
export const SECRET_COLUMN_PATTERN = /(hash|token|secret|passw|hmac|otp|salt|credential|cookie|private)/;

const exportAll = { kind: "export" } as const;

/**
 * Every tenant table (every table with a `tenant_id` column, plus `tenant` itself), in name order.
 * Keep the order: the CSVs and the manifest follow it.
 */
export const DATA_EXPORT_TABLES = {
  absence_conversation: exportAll,
  absence_report: exportAll,
  active_student_count: { kind: "exclude", reason: "derived" },
  app_user: exportAll,
  assessment: exportAll,
  attendance: exportAll,
  audit_log: exportAll,
  branch: exportAll,
  class: exportAll,
  class_assessment: exportAll,
  class_enrolment: exportAll,
  class_pattern: exportAll,
  class_session: exportAll,
  code_check_failure: { kind: "exclude", reason: "security_log" },
  commission_accrual_job: { kind: "exclude", reason: "internal" },
  commission_line: exportAll,
  commission_rule: exportAll,
  commission_statement: exportAll,
  consent_record: exportAll,
  course: exportAll,
  course_branch: exportAll,
  course_fee: exportAll,
  custom_field_definition: exportAll,
  data_export: { kind: "exclude", reason: "internal" },
  discount_request: exportAll,
  enrolment: exportAll,
  enrolment_discount: exportAll,
  enrolment_gift: exportAll,
  enrolment_overdue_state: { kind: "exclude", reason: "derived" },
  enrolment_price: exportAll,
  exercise: exportAll,
  follow_up_task: exportAll,
  guardian: exportAll,
  // #135 (0186): provider ids that mean something only to this app.
  guardian_channel_link: { kind: "exclude", reason: "internal" },
  // #137 (0187): hashes of single-use link codes.
  guardian_link_code: { kind: "exclude", reason: "secret" },
  holiday: exportAll,
  import_job: { kind: "export", files: ["file_key", "error_file_key"] },
  import_mapping: exportAll,
  import_row: exportAll,
  inbound_message: exportAll,
  lead: exportAll,
  lead_assignment_pointer: { kind: "exclude", reason: "internal" },
  lead_source: exportAll,
  lead_stage_event: exportAll,
  leave_request: exportAll,
  leave_request_part: exportAll,
  lesson_report: exportAll,
  login_attempt: { kind: "exclude", reason: "security_log" },
  makeup_credit: exportAll,
  makeup_credit_withheld: exportAll,
  message: exportAll,
  message_channel_credential: { kind: "exclude", reason: "secret" },
  message_send_log: { kind: "exclude", reason: "security_log" },
  message_setting: exportAll,
  message_template: exportAll,
  notification: { kind: "exclude", reason: "internal" },
  one_time_code: { kind: "exclude", reason: "secret" },
  // #161 (0155): the alerts job's state (which conditions are open and since when), recomputed daily.
  owner_alert: { kind: "exclude", reason: "derived" },
  password_reset_request: { kind: "exclude", reason: "security_log" },
  password_reset_token: { kind: "exclude", reason: "secret" },
  pause: exportAll,
  pay_rate: exportAll,
  pay_statement: exportAll,
  pay_statement_line: exportAll,
  payment: exportAll,
  payment_schedule: exportAll,
  payroll_period: exportAll,
  placement_test: exportAll,
  portal_account: exportAll,
  portal_account_student: exportAll,
  portal_link_token: { kind: "exclude", reason: "secret" },
  promotion: exportAll,
  promotion_branch: exportAll,
  promotion_course: exportAll,
  receipt: exportAll,
  receipt_counter: { kind: "exclude", reason: "internal" },
  // #171 (0153): the merge log (ids, field names, counts): part of the records' history.
  record_merge: exportAll,
  referral: exportAll,
  refund: exportAll,
  renewal: exportAll,
  renewal_rule: exportAll,
  room: exportAll,
  room_booking: exportAll,
  sales_target: exportAll,
  schedule_change: { kind: "export", omit: ["seq"] }, // seq: write-order counter for tie-breaks, not business data
  schedule_notice: { kind: "exclude", reason: "internal" },
  schedule_notice_change: { kind: "exclude", reason: "internal" },
  session: { kind: "exclude", reason: "secret" },
  staff_invitation_token: { kind: "exclude", reason: "secret" },
  staff_message: { kind: "exclude", reason: "internal" },
  student: exportAll,
  student_code_counter: { kind: "exclude", reason: "internal" },
  student_former_branch: exportAll,
  student_guardian: exportAll,
  student_leaving: { kind: "export", omit: ["seq"] }, // seq: write-order counter for tie-breaks, not business data
  substitution: exportAll,
  // #185 (0194): the owner's record of support visits. The admin session id is not granted to the app role.
  support_access: exportAll,
  // Machinery behind the `support.viewed` audit entries, which are exported.
  support_view: { kind: "exclude", reason: "internal" },
  syllabus: exportAll,
  syllabus_lesson: exportAll,
  teacher: exportAll,
  teacher_availability: exportAll,
  teacher_branch: exportAll,
  teacher_busy_slot: { kind: "exclude", reason: "derived" },
  teacher_contact: exportAll,
  tenant: exportAll,
  tenant_domain: { kind: "exclude", reason: "platform" },
  tenant_setting: exportAll,
  transfer: exportAll,
  transfer_amount: exportAll,
  user_branch: exportAll,
  user_credential: { kind: "exclude", reason: "secret" },
  user_request_hit: { kind: "exclude", reason: "internal" },
  voucher: exportAll,
  waiting_list_entry: exportAll,
} as const satisfies Record<string, DataExportTableRule>;

export type DataExportTableName = keyof typeof DATA_EXPORT_TABLES;

/** The exported tables, in name order, with their rule. */
export function exportedTables(): { table: DataExportTableName; omit: readonly string[]; files: readonly string[] }[] {
  return (Object.entries(DATA_EXPORT_TABLES) as [DataExportTableName, DataExportTableRule][])
    .filter(([, rule]) => rule.kind === "export")
    .map(([table, rule]) => {
      const r = rule as Extract<DataExportTableRule, { kind: "export" }>;
      return { table, omit: r.omit ?? [], files: r.files ?? [] };
    });
}

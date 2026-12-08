// Error codes and the Result shape (0007 "Result and error shape"). Servers send codes only;
// the client shows `t(`errors.${code}`)` from messages/vi.json. Slices add their domain codes
// (`<area>.<reason>`) here, with their Vietnamese text, in the PR that needs them.

export const ERROR_CODES = [
  "auth.unauthenticated",
  "auth.forbidden",
  "not_found",
  "validation.invalid",
  "conflict.stale",
  "idempotency.mismatch",
  "rate_limited",
  "internal",
  "validation.required",
  "validation.too_long",
  // Student form, parents and consent (#33)
  "students.invalid_phone",
  "students.invalid_email",
  "students.invalid_date",
  "students.date_in_future",
  "students.likely_duplicate",
  "students.guardian_already_linked",
  "students.last_guardian",
  "students.guardian_phone_taken",
  "students.guardian_not_linked",
  "students.guardian_shared_other_branch",
  "students.consent_guardian_required",
  "students.consent_scope_required",
  "absences.invalid_range",
  "absences.range_too_long",
  "absences.already_started",
  "absences.in_past",
  "syllabus.lesson_taught",
  "syllabus.invalid_link",
  "syllabus.too_many_lessons",
  // Course catalogue (#29)
  "courses.name_taken",
  "courses.offer_has_fee",
  // Rooms and holiday calendar (#35)
  "rooms.name_taken",
  "rooms.in_use",
  "holidays.end_before_start",
  "holidays.too_long",
  // Enrol a student (#34)
  "enrolments.invalid_date",
  "enrolments.date_too_far",
  "enrolments.invalid_price",
  "enrolments.course_not_offered",
  "enrolments.course_has_no_fee",
  "enrolments.salesperson_invalid",
  "enrolments.reason_required",
  "enrolments.price_required",
  "enrolments.already_enrolled",
  // Teacher profiles (#36)
  "teachers.user_taken",
  "teachers.branch_in_use",
  "teachers.link_needs_all_branches",
  // Classes (#37)
  "classes.code_taken",
  "classes.slot_end_before_start",
  "classes.slots_overlap",
  "classes.min_over_max",
  "classes.course_not_offered",
  "classes.course_retired",
  "classes.teacher_not_at_branch",
  "classes.teacher_inactive",
  "classes.room_inactive",
  "classes.schedule_locked",
  "classes.status_locked",
  // Class roster (#39)
  "classes.class_closed",
  "classes.joined_before_start",
  "classes.joined_in_past",
  "classes.joined_too_late",
  "classes.student_other_branch",
  "classes.student_not_eligible",
  "classes.student_in_class",
  "classes.class_full",
  "classes.room_full",
  "classes.override_reason_required",
  "classes.student_already_left",
  "classes.left_before_joined",
  "classes.left_before_attendance",
  "classes.left_after_current",
  // Attendance (#41)
  "attendance.not_open",
  "attendance.closed",
  "attendance.incomplete",
  "attendance.roster_changed",
  "attendance.reason_required",
  "attendance.session_cancelled",
  // Import from Excel (#26-#28): upload, column mapping, check and commit.
  "import.too_large",
  "import.too_many_rows",
  "import.empty",
  "import.unsupported_type",
  "import.unreadable",
  "import.no_header",
  "import.missing_required",
  "import.missing_student_key",
  "import.duplicate_field",
  "import.invalid_mapping",
  "import.not_editable",
  "import.check_first",
  "import.check_changed",
  "import.no_mapping",
  "import.file_missing",
  "import.file_changed",
  "import.blocking",
  "import.nothing_to_import",
  "import.action_not_allowed",
  "import.commit_failed",
  "import.not_undoable",
  "import.undo_blocked",
  "import.undo_changed",
  "import.length_required",
  "import.lessons_taught",
  "import.mode_required",
  "import.too_many_lessons",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** HTTP status for each code when a Route Handler returns it. */
export const ERROR_STATUS: Record<ErrorCode, number> = {
  "auth.unauthenticated": 401,
  "auth.forbidden": 403,
  not_found: 404,
  "validation.invalid": 422,
  "conflict.stale": 409,
  "idempotency.mismatch": 409,
  rate_limited: 429,
  internal: 500,
  "validation.required": 422,
  "validation.too_long": 422,
  "students.invalid_phone": 422,
  "students.invalid_email": 422,
  "students.invalid_date": 422,
  "students.date_in_future": 422,
  "students.likely_duplicate": 409,
  "students.guardian_already_linked": 409,
  "students.last_guardian": 422,
  "students.guardian_phone_taken": 409,
  "students.guardian_not_linked": 422,
  "students.guardian_shared_other_branch": 422,
  "students.consent_guardian_required": 422,
  "students.consent_scope_required": 422,
  "absences.invalid_range": 422,
  "absences.range_too_long": 422,
  "absences.already_started": 409,
  "absences.in_past": 422,
  "syllabus.lesson_taught": 409,
  "syllabus.invalid_link": 422,
  "syllabus.too_many_lessons": 422,
  "courses.name_taken": 409,
  "courses.offer_has_fee": 422,
  "rooms.name_taken": 409,
  "rooms.in_use": 409,
  "holidays.end_before_start": 422,
  "holidays.too_long": 422,
  "enrolments.invalid_date": 422,
  "enrolments.date_too_far": 422,
  "enrolments.invalid_price": 422,
  "enrolments.course_not_offered": 422,
  "enrolments.course_has_no_fee": 422,
  "enrolments.salesperson_invalid": 422,
  "enrolments.reason_required": 422,
  "enrolments.price_required": 422,
  "enrolments.already_enrolled": 409,
  "teachers.user_taken": 409,
  "teachers.branch_in_use": 409,
  "teachers.link_needs_all_branches": 422,
  "classes.code_taken": 409,
  "classes.slot_end_before_start": 422,
  "classes.slots_overlap": 422,
  "classes.min_over_max": 422,
  "classes.course_not_offered": 422,
  "classes.course_retired": 422,
  "classes.teacher_not_at_branch": 422,
  "classes.teacher_inactive": 422,
  "classes.room_inactive": 422,
  "classes.schedule_locked": 409,
  "classes.status_locked": 409,
  "classes.class_closed": 409,
  "classes.joined_before_start": 422,
  "classes.joined_in_past": 422,
  "classes.joined_too_late": 422,
  "classes.student_other_branch": 422,
  "classes.student_not_eligible": 422,
  "classes.student_in_class": 409,
  "classes.class_full": 409,
  "classes.room_full": 409,
  "classes.override_reason_required": 422,
  "classes.student_already_left": 409,
  "classes.left_before_joined": 422,
  "classes.left_before_attendance": 422,
  "classes.left_after_current": 422,
  "attendance.not_open": 409,
  "attendance.closed": 409,
  "attendance.incomplete": 422,
  "attendance.roster_changed": 409,
  "attendance.reason_required": 422,
  "attendance.session_cancelled": 409,
  "import.too_large": 413,
  "import.too_many_rows": 400,
  "import.empty": 400,
  "import.unsupported_type": 400,
  "import.unreadable": 400,
  "import.no_header": 400,
  "import.missing_required": 422,
  "import.missing_student_key": 422,
  "import.duplicate_field": 422,
  "import.invalid_mapping": 422,
  "import.not_editable": 409,
  "import.check_first": 409,
  "import.check_changed": 409,
  "import.no_mapping": 409,
  "import.file_missing": 409,
  "import.file_changed": 409,
  "import.blocking": 422,
  "import.nothing_to_import": 422,
  "import.action_not_allowed": 422,
  "import.commit_failed": 500,
  "import.not_undoable": 409,
  "import.undo_blocked": 409,
  "import.undo_changed": 409,
  "import.length_required": 411,
  "import.lessons_taught": 409,
  "import.mode_required": 422,
  "import.too_many_lessons": 422,
};

export type AppError = {
  code: ErrorCode;
  fields?: Record<string, ErrorCode>;
  meta?: Record<string, string | number>;
};

export type Result<T> = { ok: true; data: T } | { ok: false; error: AppError };

export function ok<T>(data: T): Result<T> {
  return { ok: true, data };
}

export function fail(code: ErrorCode, extra: Omit<AppError, "code"> = {}): { ok: false; error: AppError } {
  return { ok: false, error: { code, ...extra } };
}

/** The JSON error answer of a Route Handler: `{ error: { code } }` with the code's status. */
export function errorResponse(code: ErrorCode, extra: Omit<AppError, "code"> = {}): Response {
  return Response.json({ error: { code, ...extra } }, { status: ERROR_STATUS[code] });
}

/**
 * Client side: the 0007 error of a failed answer's JSON body, or null when the body is not one
 * or its code is not in ERROR_CODES (then the screen shows its own generic text).
 */
export function appErrorOf(body: unknown): AppError | null {
  const error = (body as { error?: unknown } | null)?.error as Partial<AppError> | undefined;
  if (!error || typeof error !== "object" || typeof error.code !== "string") return null;
  return (ERROR_CODES as readonly string[]).includes(error.code) ? (error as AppError) : null;
}

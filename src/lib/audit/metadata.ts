import { z } from "zod";
import {
  CREDENTIAL_CHANNELS,
  CUSTOM_FIELD_LIMITS,
  CUSTOM_FIELD_TYPES,
  DATA_EXPORT_ERRORS,
  ABSENCE_REPORT_SOURCES,
  ATTENDANCE_STATUSES,
  CLASS_STATUSES,
  COMMISSION_ENROLMENT_KINDS,
  COMMISSION_RULE_KINDS,
  EMPLOYMENT_TYPES,
  CONSENT_DECISIONS,
  CONSENT_SCOPES,
  CONSENT_SOURCES,
  ENROLMENT_STATUSES,
  PROMOTION_DISCOUNT_TYPES,
  PROMOTION_KINDS,
  PROMOTION_STATUSES,
  VOUCHER_STATUSES,
  REFERRAL_REWARD_KINDS,
  ROOM_BOOKING_PURPOSES,
  FOLLOW_UP_TASK_KINDS,
  FOLLOW_UP_TASK_STATUSES,
  GUARDIAN_RELATIONSHIPS,
  IMPORT_KINDS,
  LEAD_LOST_REASONS,
  LEAD_STAGES,
  LESSON_COVERAGES,
  CLASS_ASSESSMENT_KINDS,
  MESSAGE_CHANNELS,
  GUARDIAN_LINK_SOURCES,
  INBOUND_MESSAGE_STATUSES,
  MESSAGE_RETRYABLE_ERRORS,
  MESSAGE_SENDING_MODES,
  MESSAGE_TEMPLATE_CHANNELS,
  SYLLABUS_IMPORT_MODES,
  MESSAGE_RECIPIENTS,
  MESSAGE_TYPES,
  PAYMENT_METHODS,
  RENEWAL_DUE_REASONS,
  RENEWAL_LOST_REASONS,
  LEAVING_REASONS,
  STUDENT_REPORT_KINDS,
  MAKEUP_CREDIT_KINDS,
  MAKEUP_WITHHELD_REASONS,
  PAY_RATE_SCOPES,
  PAY_RATE_UNITS,
  PAY_ADJUSTMENT_KINDS,
  PAY_STATEMENT_BUILD_SCOPES,
  PAY_STATEMENT_DISCARD_REASONS,
  PAY_STATEMENT_EXPORT_FORMATS,
  PAY_STATEMENT_EXPORT_SCOPES,
  PAYROLL_PERIOD_STATUSES,
  PASSWORD_RESET_REQUEST_OUTCOMES,
  SCHEDULE_CHANGE_REASON_CODES,
  STAFF_ROLES,
  USER_REQUEST_CLASSES,
  USER_STATUSES,
  STUDENT_STATUSES,
  TRANSFER_KINDS,
  LEDGER_STATUS_FILTERS,
  SUPPORT_END_REASONS,
  SUPPORT_REASON_CODES,
  SUPPORT_VIEW_CODES,
} from "@/db/schema";
import { SETTING_KEYS } from "@/lib/settings/registry";
import {
  COURSE_AUDIT_FIELDS,
  GUARDIAN_AUDIT_FIELDS,
  GUARDIAN_MERGE_FIELDS,
  STUDENT_MERGE_FIELDS,
  USER_AUDIT_FIELDS,
  STUDENT_AUDIT_FIELDS,
  STUDENT_FIELD_AUDIT_FIELDS,
  IMPORT_FILLED_AUDIT_FIELDS,
  IMPORT_TEACHER_FILLABLE_FIELDS,
  LESSON_REPORT_AUDIT_FIELDS,
  MESSAGE_SEND_RESOLVED_OUTCOMES,
  MESSAGE_VIEW_SOURCES,
  OVERRIDE_REASON_CODES,
  CLASH_OVERRIDE_REASON_CODES,
  CLASH_OVERRIDE_VIA,
  TRIAL_RELEASE_CAUSES,
  OVERRIDABLE_CLASH_KINDS,
  SESSION_FLAG_PROBLEMS,
  SESSION_ADDED_KINDS,
  PORTAL_SIGN_IN_FAILURE_REASONS,
  PRICE_OVERRIDE_REASON_CODES,
  PROMOTION_AUDIT_FIELDS,
  VOUCHER_AUDIT_FIELDS,
  OVERDUE_OVERRIDE_REASON_CODES,
  SIGN_IN_FAILURE_REASONS,
  SIGN_IN_METHODS,
  SUPPORT_REFUSALS,
  TRIAL_CONFIRMATION_OUTCOMES,
  AUDIT_ACTIONS,
  type AuditAction,
} from "./actions";

/**
 * Per-action metadata allowlist (issue #12, first layer).
 *
 * Each audit action lists the metadata keys it may carry and the shape of each value. The
 * writer keeps only listed keys whose values match; everything else is dropped. The generic
 * sanitiser (./sanitize.ts) then runs over what is left as a second layer.
 *
 * Adding an action to AUDIT_ACTIONS needs an entry here (the type below enforces it). Keep
 * values to enums, ids and counts: never names, phone numbers, emails, URLs or free text.
 */

/** A permission key of `can()`, e.g. `import.upload`. */
export const PERMISSION_KEY = /^[a-z][a-z_]{0,31}(\.[a-z][a-z_]{0,31}){1,3}$/;

/** A non-negative row count. */
const COUNT = z.number().int().nonnegative().max(1_000_000);
/** As message_channel_credential_account_id_check. */
const CHANNEL_ACCOUNT_ID = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** An amount in VND: a non-negative integer (money is never a float). */
const VND = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/** A signed amount in VND (a total that voids and refunds can bring below zero). */
const SIGNED_VND = z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
/** A phone masked by maskPhone() (src/lib/messaging): seven `*` and the last three digits. */
export const MASKED_PHONE = /^[*]{7}[0-9]{3}$/;

type MetadataShape = Record<string, z.ZodType>;

/** A month `YYYY-MM` (tenant calendar). */
const MONTH = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
/**
 * pay_report.exported / commission_report.exported (#170 AC4): one entry per section and branch in
 * the file (entity = the branch). Never amounts, names or people's ids.
 */
const PAY_COMMISSION_REPORT_EXPORT_METADATA = {
  /** First month of the range, `YYYY-MM`. */
  month: MONTH,
  /** Last month of the range, `YYYY-MM`. */
  toMonth: MONTH,
  /** Months of this entry's branch in the section's sheet that have any figure (0 allowed). */
  rows: COUNT,
  /** A provisional amount (a draft statement, or commission not yet on a statement) of this branch is in the sheet. */
  includesDraft: z.boolean(),
  /** Branches the file covered; one entry per branch, the branch is the entry's entity. */
  branchCount: COUNT,
} satisfies MetadataShape;

/**
 * pay_report.people_viewed / commission_report.people_viewed (#414): one entry per section shown
 * and per branch of the report (entity = the branch). Never amounts, names or people's ids.
 */
const PAY_COMMISSION_REPORT_PEOPLE_METADATA = {
  /** First month of the range, `YYYY-MM`. */
  month: MONTH,
  /** Last month of the range, `YYYY-MM`. */
  toMonth: MONTH,
  /** People ranked in the section's panel (over all the report's branches; 0 allowed). */
  rows: COUNT,
  /** Branches the report covered; one entry per branch, the branch is the entry's entity. */
  branchCount: COUNT,
} satisfies MetadataShape;

/**
 * A tenant setting value in an audit entry (issue #78): a whole number, a boolean, null ("no
 * limit"), a short code-like string (formats, enum values) or a short list of those. Strings
 * that the sanitiser would drop (spaces, non-ASCII) are not stored; saveCenterRules() then
 * writes `valuesOmitted` instead.
 */
const SETTING_VALUE = z.union([
  z.number().int(),
  z.boolean(),
  z.null(),
  z.string().max(40),
  z.array(z.union([z.number().int(), z.string().max(40)])).max(20),
]);

/** A calendar date `YYYY-MM-DD` (tenant time zone, ADR 0007). */
const DATE = z.iso.date();
/** A moment in UTC, ISO 8601 with `Z` (e.g. `2027-01-10T02:00:00.000Z`; no 9-digit run, so the phone scan keeps it). */
const INSTANT = z.iso.datetime();
/** Names of changed fields, each at most once (never their values). */
const fieldList = <T extends readonly [string, ...string[]]>(fields: T) =>
  z
    .array(z.enum(fields))
    .min(1)
    .max(fields.length)
    .refine((xs) => new Set(xs).size === xs.length, "duplicate field");
/**
 * A custom student field as saved (#172). `visibleTo` lists the extra roles that see it: a key naming
 * teachers would be dropped by the sanitiser.
 */
const STUDENT_FIELD_STATE = {
  fieldType: z.enum(CUSTOM_FIELD_TYPES),
  required: z.boolean(),
  visibleTo: z.array(z.enum(["teacher", "hr"])).max(2),
  optionCount: COUNT,
};
/** Whether a closure applies to the whole center or to one branch (the branch is the entry's branch_id). */
const HOLIDAY_SCOPE = z.enum(["center", "branch"]);

/** A percentage in basis points (1250 = 12.5 %; ADR 0005). */
const PERCENT_BP = z.number().int().min(0).max(10_000);
/** A promotion's terms as saved (#110, migration 0079): `promotion.created` and `promotion.updated`. */
const PROMOTION_TERMS = {
  status: z.enum(PROMOTION_STATUSES),
  kind: z.enum(PROMOTION_KINDS),
  /** Early renewal only (#112). */
  renewalWindowDays: COUNT.nullable().optional(),
  discountType: z.enum(PROMOTION_DISCOUNT_TYPES),
  percentBp: PERCENT_BP.nullable(),
  amountVnd: VND.nullable(),
  allCourses: z.boolean(),
  courseCount: COUNT,
  branchIds: z.array(z.uuid()).max(50),
  validFrom: DATE,
  validTo: DATE.nullable(),
  combinable: z.boolean(),
  usageLimit: COUNT.nullable(),
};

/**
 * class_assessment.* (#173, migration 0116): the sheet as saved. `maxScore` is the top of the scale
 * (class_assessment.max_score, numeric(6,2), passed as canonical decimal text, never a float); not a result.
 */
const CLASS_ASSESSMENT_METADATA = {
  classId: z.uuid(),
  kind: z.enum(CLASS_ASSESSMENT_KINDS),
  assessedOn: DATE,
  maxScore: z.string().regex(/^(?!0+(\.0+)?$)\d{1,4}(\.\d{1,2})?$/),
};
/** Result fields of a placement test (placement_test.result_saved metadata.fields; names only). */
export const PLACEMENT_RESULT_AUDIT_FIELDS = ["assessedOn", "score", "maxScore", "scale", "level", "comment"] as const;

/** Sheet fields an update may change (class_assessment.updated metadata.fields). */
export const CLASS_ASSESSMENT_AUDIT_FIELDS = ["kind", "assessedOn", "maxScore", "scale"] as const;

/** pay_statement.built / .rebuilt (#142, migration 0093): a row of app_pay_build_statements. */
const PAY_STATEMENT_BUILD_METADATA = {
  periodId: z.uuid(),
  teacherId: z.uuid(),
  /** `period`: the whole period was calculated; `teacher`: one teacher's statements. */
  scope: z.enum(PAY_STATEMENT_BUILD_SCOPES),
  /** Lines for taught sessions (`session_line_count`; "session" is a forbidden metadata key token). */
  taughtLineCount: COUNT,
  /** Of those, lines with no matching rate (the statement cannot be approved until they are priced). */
  unpricedLineCount: COUNT,
  adjustmentLineCount: COUNT,
  /** Taught sessions of the teacher at the branch in the period on no line (`unpaid_session_count`). */
  unpaidTaughtCount: COUNT,
  /** Sum of the lines' amounts (unpriced lines count 0). */
  totalVnd: SIGNED_VND,
  /** The statement's version after the build. */
  version: COUNT,
} as const;

/** pay_statement.adjustment_added / .adjustment_removed (#143 AC1, migration 0097). */
const PAY_ADJUSTMENT_METADATA = {
  periodId: z.uuid(),
  teacherId: z.uuid(),
  /** The adjustment line (removed: the id it had). */
  lineId: z.uuid(),
  kind: z.enum(PAY_ADJUSTMENT_KINDS),
  /** The signed amount stored on the line (a deduction is negative). */
  amountVnd: SIGNED_VND,
  /** The approved line of an earlier period it corrects (#116 AC5), if any. */
  correctsLineId: z.uuid().nullable(),
  /** Added: the draft was created for it (no part at that branch yet). Removed: the draft had no line left and was discarded. */
  statementCreated: z.boolean(),
  statementDiscarded: z.boolean(),
  /** The statement's version after the change (absent when it was discarded). */
  version: COUNT,
} as const;

export const AUDIT_METADATA_SCHEMAS = {
  "auth.sign_in": { method: z.enum(SIGN_IN_METHODS) },
  "auth.sign_out": {},
  "auth.sign_in_failed": {
    reason: z.enum(SIGN_IN_FAILURE_REASONS),
    method: z.enum(SIGN_IN_METHODS),
    /** Refused by the per-IP limit across centers (#361), not by the center's own limits. */
    allCenters: z.literal(true).optional(),
  },
  "permission.denied": {
    permission: z.string().regex(PERMISSION_KEY),
    role: z.enum(STAFF_ROLES).nullable(),
  },
  "seed.created": {},
  "import.uploaded": { totalRows: COUNT },
  "import.checked": {
    ready: COUNT,
    warning: COUNT,
    error: COUNT,
    duplicate: COUNT,
    /** Rows matched to a student of a branch outside the user's branches (cross-branch read). */
    crossBranchMatches: COUNT,
    /** Distinct contact numbers looked up across branches by that check (count only). */
    lookups: COUNT,
  },
  "import.error_file_downloaded": { rows: COUNT },
  "import.committed": {
    /** Students created. */
    created: COUNT,
    /** Existing students whose empty fields were filled (one import.student_filled each). */
    filled: COUNT,
    /** Rows not saved (errors, duplicates the user skipped). */
    skipped: COUNT,
    /** Guardians created (one per new normalised parent phone). Not `guardians…`: person keys must be ids. */
    familiesCreated: COUNT,
    /** Existing guardians a new student was linked to (siblings, also across branches). */
    familiesReused: COUNT,
    /** Distinct parent contact numbers looked up across branches at commit (as in import.checked). */
    lookups: COUNT,
    /** What the job imported (issue #30); absent on student imports committed before it. */
    kind: z.enum(IMPORT_KINDS),
    /** Enrolment imports: enrolments created (also in `created`). */
    enrolmentsCreated: COUNT,
    /**
     * Enrolment imports: students set to enrolled (one import.student_enrolled each). Not
     * `students…`: person keys must be ids.
     */
    enrolledCount: COUNT,
    /**
     * Enrolment imports (#271): enquiries (leads) moved to enrolled. Not `leads…`: person keys
     * must be ids.
     */
    enquiriesEnrolled: COUNT,
    /** Enrolment imports: enrolments saved without an agreed price (unknown, not 0). */
    pricesUnknown: COUNT,
    /** Syllabus imports (#91): lessons created, and the course's lessons replaced (removed). */
    lessonsCreated: COUNT,
    lessonsRemoved: COUNT,
    /** Syllabus imports: appended after the course's lessons, or replaced them. */
    syllabusMode: z.enum(SYLLABUS_IMPORT_MODES),
    /** Syllabus imports: the course whose syllabus changed (as in syllabus.changed). */
    courseId: z.uuid(),
    /** Syllabus imports: sessions not yet taught whose lesson changed (as in syllabus.changed). */
    upcomingUpdatedCount: COUNT,
    /** Payment imports (#87): payments created (also in `created`). A count, never an amount. */
    paymentsCreated: COUNT,
    /**
     * Teacher, room and class imports (#177, ADR 0022). Counts only. The architect's contract names
     * `linkedCount` and `sessionsCreated`, but "link" and "session" are forbidden key parts
     * (sanitize.ts): `matchedCount` and `lessonsPlanned` stand for them.
     */
    profilesCreated: COUNT,
    matchedCount: COUNT,
    roomsCreated: COUNT,
    classesCreated: COUNT,
    lessonsPlanned: COUNT,
    placedCount: COUNT,
  },
  "import.student_filled": {
    importJobId: z.uuid(),
    /** Names of the filled fields, each at most once; never their values. */
    fields: z
      .array(z.enum(IMPORT_FILLED_AUDIT_FIELDS))
      .min(1)
      .max(IMPORT_FILLED_AUDIT_FIELDS.length)
      .refine((xs) => new Set(xs).size === xs.length, "duplicate field"),
  },
  "import.student_enrolled": {
    importJobId: z.uuid(),
    /** Status before the import; `enrolled` students are not changed and not logged. */
    previousStatus: z.enum(["lead", "left"]),
  },
  "import.teacher_linked": {
    importJobId: z.uuid(),
    /** The teacher was not at the job's branch before. */
    branchAdded: z.boolean(),
    /** The teacher's login got access to the job's branch with it. */
    loginBranchAdded: z.boolean(),
    /** Contact fields filled because they were empty; names only. */
    fields: z.array(z.enum(IMPORT_TEACHER_FILLABLE_FIELDS)).max(IMPORT_TEACHER_FILLABLE_FIELDS.length),
  },
  "import.undone": {
    /** What the job imported. */
    kind: z.enum(IMPORT_KINDS),
    /** Students the job created that were deleted. Not `students…`: person keys must be ids. */
    recordsRemoved: COUNT,
    /** Guardians the job created that were deleted (no other student linked to them). */
    familiesRemoved: COUNT,
    /** Enrolments the job created that were deleted (with their price rows). */
    enrolmentsRemoved: COUNT,
    /** Fields of existing records cleared back to empty (the job's "fill" values). */
    fieldsCleared: COUNT,
    /** Existing records whose status before the job was restored (enrolment imports). */
    statusesRestored: COUNT,
    /** Enrolment imports (#271): enquiries moved back to their previous stage, and left as they were. */
    enquiriesRestored: COUNT,
    enquiriesKept: COUNT,
    /** Import rows marked undone. */
    rows: COUNT,
    /** Syllabus imports (#91): lessons the job created that were deleted, and replaced lessons put back. */
    lessonsRemoved: COUNT,
    lessonsRestored: COUNT,
    courseId: z.uuid(),
    upcomingUpdatedCount: COUNT,
    /** Payment imports (#87): imported payments that were deleted. A count, never an amount. */
    paymentsRemoved: COUNT,
    /** Teacher, room and class imports (#177): what the job created and what the undo took back. Counts only. */
    profilesCreated: COUNT,
    matchedCount: COUNT,
    roomsCreated: COUNT,
    classesCreated: COUNT,
    lessonsPlanned: COUNT,
    placedCount: COUNT,
  },
  "course.created": { branchCount: COUNT },
  "course.updated": {
    /** Names of the changed fields, each at most once; never their values. */
    fields: z
      .array(z.enum(COURSE_AUDIT_FIELDS))
      .min(1)
      .max(COURSE_AUDIT_FIELDS.length)
      .refine((xs) => new Set(xs).size === xs.length, "duplicate field"),
  },
  "course.fee_changed": { oldFeeVnd: VND.nullable(), newFeeVnd: VND },
  "portal.sign_in": { method: z.enum(SIGN_IN_METHODS), recipientMasked: z.string().regex(MASKED_PHONE) },
  "portal.sign_in_failed": {
    reason: z.enum(PORTAL_SIGN_IN_FAILURE_REASONS),
    method: z.enum(SIGN_IN_METHODS),
    recipientMasked: z.string().regex(MASKED_PHONE),
    /** Refused by the per-IP limit across centers (#361). */
    allCenters: z.literal(true).optional(),
  },
  "portal.sign_out": {},
  "portal.phone_moved": {
    method: z.enum(SIGN_IN_METHODS),
    previousMasked: z.string().regex(MASKED_PHONE),
    recipientMasked: z.string().regex(MASKED_PHONE),
  },
  "portal.account_detached": { previousMasked: z.string().regex(MASKED_PHONE) },
  "portal.link_sign_in": { method: z.literal("portal_link"), recipientMasked: z.string().regex(MASKED_PHONE) },
  // Schedule chain (0015_schedule_chain). Keys avoid the sanitiser's person words unless they
  // are ids (`maxSize`, not `maxStudents`), and nothing carries a name, note or free text.
  "room.created": { capacity: COUNT, isActive: z.boolean() },
  "room.updated": {
    fields: fieldList(["name", "capacity", "equipmentNote", "isActive"] as const),
    capacity: COUNT,
    isActive: z.boolean(),
  },
  "room.deleted": {},
  "holiday.created": {
    startDate: DATE,
    endDate: DATE,
    scope: HOLIDAY_SCOPE,
    /** Added from the suggested public-holiday list (issue #35 AC4), not typed by hand. */
    fromSuggestions: z.boolean(),
  },
  "holiday.updated": {
    fields: fieldList(["name", "startDate", "endDate", "scope"] as const),
    startDate: DATE,
    endDate: DATE,
    scope: HOLIDAY_SCOPE,
  },
  "holiday.deleted": { startDate: DATE, endDate: DATE, scope: HOLIDAY_SCOPE },
  "teacher.created": {
    homeBranchId: z.uuid(),
    branchIds: z.array(z.uuid()).min(1).max(20),
    employmentType: z.enum(EMPLOYMENT_TYPES).nullable(),
    /** The linked staff login, if any. */
    appUserId: z.uuid().nullable(),
    /** Branches the linked login was given with the profile (user_branch rows added). */
    loginBranchesAdded: z.array(z.uuid()).max(20),
    /** Always empty on create; kept for the same shape as teacher.updated. */
    loginBranchesRemoved: z.array(z.uuid()).max(20),
  },
  "teacher.updated": {
    fields: fieldList([
      "fullName",
      "displayName",
      "homeBranchId",
      "branchIds",
      "levels",
      "employmentType",
      "isActive",
      "appUserId",
      // Contact (#177): the names of the fields only, never the values.
      "phone",
      "email",
    ] as const),
    homeBranchId: z.uuid(),
    branchIds: z.array(z.uuid()).min(1).max(20),
    isActive: z.boolean(),
    appUserId: z.uuid().nullable(),
    /** Branches the linked login gained (user_branch rows added), ids only. */
    loginBranchesAdded: z.array(z.uuid()).max(20),
    /** Branches the linked login lost with a removed teacher branch (user_branch rows deleted). */
    loginBranchesRemoved: z.array(z.uuid()).max(20),
  },
  "class.created": {
    courseId: z.uuid(),
    teacherId: z.uuid().nullable(),
    roomId: z.uuid().nullable(),
    startDate: DATE,
    /** class.max_students / min_students (not `maxStudents`: person words are ids only). */
    maxSize: COUNT,
    minToOpen: COUNT.nullable(),
    /** Number of weekly slots in the pattern. */
    slots: COUNT,
    /** Created as a planned class without sessions, to be confirmed later (#145; teacher and room may be null). */
    scheduleLater: z.boolean(),
  },
  "class.updated": {
    fields: fieldList([
      "name",
      "code",
      "teacherId",
      "roomId",
      "startDate",
      "maxSize",
      "minToOpen",
      "status",
      "pattern",
    ] as const),
    status: z.enum(CLASS_STATUSES),
    teacherId: z.uuid().nullable(),
    roomId: z.uuid().nullable(),
    /** First local date from which future sessions took the new teacher or room. */
    appliedFrom: DATE,
    /** #399: the `class_update` log row, when the teacher, room, timetable or start date changed. */
    changeId: z.uuid(),
    /** #399: the families are told by a message; absent when there was nothing to tell. */
    familiesNotified: z.boolean(),
  },
  "class.sessions_generated": {
    /** Sessions inserted. */
    created: COUNT,
    /** Future untaught sessions deleted and replaced (0 on first generation). */
    removed: COUNT,
    /** Taught sessions left as they were. */
    kept: COUNT,
    /** Pattern days skipped because of a closure (pushed to the end). */
    closedDaysSkipped: COUNT,
    firstDate: DATE,
    plannedEndDate: DATE,
  },
  "class.student_added": {
    classId: z.uuid(),
    enrolmentId: z.uuid(),
    studentId: z.uuid(),
    joinedOn: DATE,
    /** The roster went past the class maximum (owner or branch manager override, defaults row 24). */
    overMaximum: z.boolean(),
    reasonCode: z.enum(OVERRIDE_REASON_CODES),
  },
  "class.student_updated": {
    classId: z.uuid(),
    studentId: z.uuid(),
    fields: fieldList(["joinedOn", "leftOn"] as const),
    joinedOn: DATE,
    leftOn: DATE.nullable(),
  },
  "class.student_removed": { classId: z.uuid(), enrolmentId: z.uuid(), studentId: z.uuid(), leftOn: DATE },
  "attendance.recorded": {
    classId: z.uuid(),
    present: COUNT,
    absent: COUNT,
    late: COUNT,
    excused: COUNT,
    /** The save also set the session to taught (defaults row 8; only once it has started). */
    markedTaught: z.boolean(),
  },
  "attendance.corrected": {
    classId: z.uuid(),
    studentId: z.uuid(),
    /** Which parts changed; the note's text is never logged. */
    fields: fieldList(["status", "note"] as const),
    previousStatus: z.enum(ATTENDANCE_STATUSES),
    status: z.enum(ATTENDANCE_STATUSES),
    /** Changed after the teacher's edit window (owner or branch manager only, defaults row 22). */
    afterWindow: z.boolean(),
    reasonCode: z.enum(OVERRIDE_REASON_CODES),
  },
  "student.list_viewed": {
    /** Rows shown on the page. */
    rows: COUNT,
    /** Whether a search term was given (the term itself is never stored). */
    searched: z.boolean(),
    /** Another list that names students and reuses this action: the make-up credits (#158) or the portal sign-ins (#514) behind the owner's overview figures. Absent = the student list. */
    list: z.enum(["makeup_credits", "portal_sign_ins"]),
  },
  "student.created": {
    /** The parent was an existing one of the center (the student was linked as a sibling). */
    familyReused: z.boolean(),
    /** Staff saved although a likely duplicate was shown (defaults row 16). */
    duplicateOverridden: z.boolean(),
  },
  "student.parent_looked_up": { matched: z.boolean(), matchCount: COUNT, hiddenCount: COUNT },
  "student.updated": {
    fields: fieldList(STUDENT_AUDIT_FIELDS),
    /** The center's own fields that changed (#172): definition ids, never labels or values. */
    customFieldIds: z.array(z.uuid()).min(1).max(CUSTOM_FIELD_LIMITS.activeFields),
    previousMasked: z.string().regex(MASKED_PHONE).nullable(),
    currentMasked: z.string().regex(MASKED_PHONE).nullable(),
    statusFrom: z.enum(STUDENT_STATUSES),
    statusTo: z.enum(STUDENT_STATUSES),
    recipientFrom: z.enum(MESSAGE_RECIPIENTS),
    recipientTo: z.enum(MESSAGE_RECIPIENTS),
  },
  "student_field.created": STUDENT_FIELD_STATE,
  "student_field.updated": { ...STUDENT_FIELD_STATE, fields: fieldList(STUDENT_FIELD_AUDIT_FIELDS) },
  "student_field.archived": {},
  "student_field.restored": {},
  "student.guardian_linked": {
    guardianId: z.uuid(),
    relationship: z.enum(GUARDIAN_RELATIONSHIPS),
    primary: z.boolean(),
    /** An existing parent of the center (sibling), not one created with this link. */
    existing: z.boolean(),
  },
  "student.guardian_unlinked": { guardianId: z.uuid() },
  "student.guardian_changed": {
    guardianId: z.uuid(),
    fields: fieldList(["relationship", "primary"] as const),
  },
  "guardian.updated": {
    fields: fieldList(GUARDIAN_AUDIT_FIELDS),
    previousMasked: z.string().regex(MASKED_PHONE).nullable(),
    currentMasked: z.string().regex(MASKED_PHONE).nullable(),
  },
  "consent.recorded": {
    scope: z.enum(CONSENT_SCOPES),
    decision: z.enum(CONSENT_DECISIONS),
    source: z.enum(CONSENT_SOURCES),
    guardianId: z.uuid().nullable(),
  },
  "consent.withdrawn": {
    scope: z.enum(CONSENT_SCOPES),
    source: z.enum(CONSENT_SOURCES),
    guardianId: z.uuid().nullable(),
    /** The adult student withdrew for themselves (portal), not a parent. (No "student" in the key: the sanitiser drops it.) */
    selfDecided: z.boolean(),
    /** Staff wrote a note (always, for staff); the note itself is never in the audit log. (No "note" in the key.) */
    explained: z.boolean(),
    /** Portal scope only: the account still sees at least one child afterwards (else it was signed out). */
    accessRemains: z.boolean().optional(),
  },
  "enrolment.created": {
    studentId: z.uuid(),
    courseId: z.uuid(),
    /** The credited salesperson (an app_user id); null when none. */
    salespersonUserId: z.uuid().nullable(),
    /**
     * enrolment.sessions_purchased; null for courses sold by months (defaults row 29). Not
     * `sessionsPurchased`: keys containing `session` are dropped by the sanitiser (secret words).
     */
    purchasedCount: COUNT.nullable(),
    startDate: DATE,
    /** Whether an agreed price (revision 1) was saved with the enrolment. */
    priceSet: z.boolean(),
    /** The course fee at the branch when enrolled; null when the course has none. */
    listPriceVnd: VND.nullable(),
    agreedPriceVnd: VND.nullable(),
    /** The agreed price differs from the fee (owner only until discount approval, defaults row 21). */
    priceOverridden: z.boolean(),
    /** Present when priceOverridden. */
    reasonCode: z.enum(PRICE_OVERRIDE_REASON_CODES),
    /** The promotions applied (#111), in line order; [] when none. */
    promotionIds: z.array(z.uuid()).max(10),
    /** The vouchers applied (#148, migration 0148), in line order; absent or [] when none. Never the codes. */
    voucherIds: z.array(z.uuid()).max(10).optional(),
    /** Total of the discount lines, promotions and vouchers (list price - agreed price); 0 when none. */
    discountVnd: VND,
    /** The student's status before; a lead becomes enrolled. Not `previousStudentStatus`: person keys must be ids. */
    previousStatus: z.enum(STUDENT_STATUSES),
    /** Saved although the student already had an active enrolment in the course (AC5). */
    duplicateOverridden: z.boolean(),
    /** Saved despite overdue tuition by an owner or branch manager (#120; see enrolment.overdue_override). */
    overdueOverridden: z.boolean(),
  },
  "student.viewed": {
    /** Whether agreed prices (restricted tuition figures) were in the response (ADR 0007 step 5). */
    tuitionShown: z.boolean(),
  },
  "absence.recorded": {
    studentId: z.uuid(),
    fromDate: DATE,
    toDate: DATE,
    /** Existing reports of the student that overlapped or touched the new dates (AC4), including the kept one (the entity). */
    mergedCount: COUNT,
    /** The merged reports that were removed into the kept one (the kept one is the entity). */
    mergedIds: z.array(z.uuid()).max(100),
    /** Scheduled sessions (lessons) of the student in the range when it was saved (AC1); not "session…": the sanitiser drops such keys. */
    lessonCount: COUNT,
    /** Where the report came from (#97: `portal`); absent on staff entries written before #97. */
    source: z.enum(ABSENCE_REPORT_SOURCES),
    /** The portal account that sent a `portal` report (#97); the actor is anonymous. */
    portalAccountId: z.uuid(),
    /** The conversation staff completed from the review queue (#134). */
    conversationId: z.uuid(),
  },
  "absence.deleted": { studentId: z.uuid(), fromDate: DATE, toDate: DATE },
  "syllabus.changed": {
    courseId: z.uuid(),
    lessonCount: COUNT,
    addedCount: COUNT,
    changedCount: COUNT,
    removedCount: COUNT,
    /** Sessions not yet taught whose lesson changed (they follow the lessons in date order, #99); not "…link…": the sanitiser drops such keys. */
    upcomingUpdatedCount: COUNT,
  },
  "class.lessons_relinked": {
    /** Sessions not yet taught whose lesson changed (the count app_relink_class_lessons returns); not "…link…": the sanitiser drops such keys. */
    upcomingUpdatedCount: COUNT,
  },
  "lesson_report.saved": {
    classId: z.uuid(),
    /** The lesson the report covers (lesson_report.syllabus_lesson_id); null without a syllabus lesson (AC5). */
    syllabusLessonId: z.uuid().nullable(),
    coverage: z.enum(LESSON_COVERAGES),
    /** This save created the report (first save of the session). */
    created: z.boolean(),
    /** Fields that differ from the stored report (every filled field on the first save); never their texts. */
    fields: fieldList(LESSON_REPORT_AUDIT_FIELDS),
  },
  "lesson_report.corrected": {
    classId: z.uuid(),
    syllabusLessonId: z.uuid().nullable(),
    /** Null when the correction created the report. */
    previousCoverage: z.enum(LESSON_COVERAGES).nullable(),
    coverage: z.enum(LESSON_COVERAGES),
    created: z.boolean(),
    fields: fieldList(LESSON_REPORT_AUDIT_FIELDS),
    /** Saved after the teacher's edit window (defaults row 22): the reason code is then required. */
    afterWindow: z.boolean(),
    reasonCode: z.enum(OVERRIDE_REASON_CODES),
  },
  "payment.recorded": {
    enrolmentId: z.uuid(),
    amountVnd: VND,
    method: z.enum(PAYMENT_METHODS),
    /** Whether a note was entered (#84; named so the sanitiser, which drops keys containing "note", keeps it). The text stays on the payment row, never in the log. */
    annotated: z.boolean(),
    /** The payment left the enrolment in credit (balance below zero, confirmed overpayment, #84 AC2). */
    overpaid: z.boolean(),
    /** Recorded by a correction (#86 AC2, app_correct_payment): the payment it replaces (voided in the same transaction). */
    correctsPaymentId: z.uuid(),
  },
  "payment.voided": {
    enrolmentId: z.uuid(),
    amountVnd: VND,
    /** Allowed only by the "own payment, same day" rule (setting payments.void_own_same_day_roles). */
    ownSameDay: z.boolean(),
    /**
     * Voided by a correction (#86 AC2): the payment recorded in its place. The reason itself is
     * free text and stays on the payment row (payment.void_reason, write-once), which this entry
     * names as its entity; never in the log.
     */
    replacementPaymentId: z.uuid(),
  },
  "payment_schedule.changed": {
    /** Instalments of the saved schedule (1 to payments.max_instalments). */
    instalmentCount: COUNT,
    added: COUNT,
    /** Kept instalments whose date, amount or position changed. */
    changed: COUNT,
    /** Instalments cancelled (never one with payments). */
    removed: COUNT,
    /** Sum of the instalments = the agreed price when saved. */
    totalVnd: VND,
  },
  "receipt.downloaded": {
    paymentId: z.uuid(),
    enrolmentId: z.uuid(),
    /** The payment was voided: the PDF carries the "Đã huỷ" mark (#85 AC4). */
    voided: z.boolean(),
    /** A download by a family from the portal (#132): the actor is anonymous, so the account id says who. */
    source: z.enum(["portal"]).optional(),
    portalAccountId: z.uuid().optional(),
  },
  "ledger.exported": {
    /** Rows of this entry's branch written to the file (0 allowed; the file holds at most TUITION_LEDGER_EXPORT_MAX). */
    rows: COUNT,
    /** The filtered set had more rows than the export cap; the file holds the first ones in list order. */
    truncated: z.boolean(),
    /** Branches the export covered; one entry per branch, the branch is the entry's entity. */
    branchCount: COUNT,
    /** Tuition status filter; absent = every status. */
    tuitionStatuses: z.array(z.enum(LEDGER_STATUS_FILTERS)).max(LEDGER_STATUS_FILTERS.length),
    /** Enrolment status filter; absent = every status. */
    enrolmentStatuses: z.array(z.enum(ENROLMENT_STATUSES)).max(ENROLMENT_STATUSES.length),
    courseId: z.uuid(),
    salespersonId: z.uuid(),
    /** Next instalment due date range, inclusive (tenant calendar dates). */
    dueFrom: DATE,
    dueTo: DATE,
  },
  // Finance report exports (#167, #168; migration 0070, #270). Counts, codes and months only.
  "finance_report.exported": {
    /** Which report: "Earned and outstanding" (#168), "Cash collected" (#167), "Discounts, referrals and promotions" (#166) or the owner's branch comparison (#160). */
    report: z.enum(["earned_outstanding", "cash_collected", "promotion_usage", "owner_comparison"]),
    /** `promotion_usage` only (issue #166): the part downloaded, one of the three reports or the whole file. */
    part: z.enum(["all", "discounts", "referrals", "promotions"]),
    /** The report's month (`cash_collected` and `promotion_usage`: the first month of the range), `YYYY-MM` (tenant calendar). */
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    /** `cash_collected` and `promotion_usage` (issues #167, #166): the last month of the range, `YYYY-MM`. */
    toMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    /** Rows of this entry's branch in the file's main sheet (0 allowed). */
    rows: COUNT,
    /** A detail sheet (`cash_collected`: refunds, transfers or pauses) was cut at the export cap. */
    truncated: z.boolean(),
    /** `owner_comparison` only (#505): what the rows are, branches (absent), courses or levels; `rows` is then the file's row count. */
    by: z.enum(["course", "level"]),
    /** Branches the export covered; one entry per branch, the branch is the entry's entity. */
    branchCount: COUNT,
  },
  // Message queue (0045): codes and counts only, no recipient, phone, text or message type.
  "message.send_unknown": {
    /** The channel whose call was under way (message.channel). */
    channel: z.enum(MESSAGE_CHANNELS),
    /** The delivery attempt that was under way (message.attempts, 1 to 20). */
    attempt: z.number().int().min(1).max(20),
  },
  "message.send_resolved": {
    /** The channel whose call answered late (the attempt's channel). */
    channel: z.enum(MESSAGE_CHANNELS),
    /** The delivery attempt the answer belongs to (1 to 20). */
    attempt: z.number().int().min(1).max(20),
    /** What the channel reported: `sent`, or its error code (the row's new last_error_code). */
    outcome: z.enum(MESSAGE_SEND_RESOLVED_OUTCOMES),
  },
  "message.rate_limited": {
    /** Messages to the same phone found within the window (sent, or in flight). */
    recentCount: COUNT,
    /** The cap (messaging.max_per_recipient) and the window (messaging.recipient_window_hours). */
    maxCount: COUNT,
    windowHours: z.number().int().min(1).max(168),
  },
  // Heavy requests per user (0170, #575): the class and the limit, never what was asked for.
  "request.rate_limited": {
    requestClass: z.enum(USER_REQUEST_CLASSES),
    maxCount: COUNT,
    windowMinutes: z.number().int().min(1).max(1440),
  },
  // Message log (0096, #131): no recipient, phone, text or message type.
  "message.viewed": {
    /** Where the message was opened: the message log, or the student profile's Messages section. */
    source: z.enum(MESSAGE_VIEW_SOURCES),
  },
  "message.retried": {
    /** The error the message had when it was retried (message.retry_error_code). */
    errorCode: z.enum(MESSAGE_RETRYABLE_ERRORS),
  },
  "message_setting.changed": {
    type: z.enum(MESSAGE_TYPES),
    oldEnabled: z.boolean(),
    newEnabled: z.boolean(),
    /** #130 (0143): the sending mode before and after; left out by #119's switch, which never changes it. */
    oldMode: z.enum(MESSAGE_SENDING_MODES).optional(),
    newMode: z.enum(MESSAGE_SENDING_MODES).optional(),
  },
  "setting.changed": {
    setting: z.enum(SETTING_KEYS),
    oldValue: SETTING_VALUE,
    newValue: SETTING_VALUE,
    /** The old value was the default (no stored row, or a stored value equal to it). */
    wasDefault: z.boolean(),
    /** The new value is the default (the row is removed; ADR 0013). */
    isDefault: z.boolean(),
    /** A text value could not be stored safely in the log (spaces, non-ASCII letters); values left out. */
    valuesOmitted: z.literal(true),
  },
  "registration_form.printed": {
    /** The enrolment's student (the entity is the enrolment). */
    studentId: z.uuid(),
    /** The enrolment_price revision printed (the current one when the form was opened). */
    priceRevision: z.number().int().min(1).max(32767),
    /** `due` instalments printed (0 when the built-in single instalment was printed). */
    instalmentCount: COUNT,
    /** No schedule was saved: the form showed one instalment of the agreed price due on the start date (defaults row 46). */
    scheduleDefault: z.boolean(),
    /** The center has no policy text: the neutral built-in placeholder was printed (issue #88 AC2). */
    policyPlaceholder: z.boolean(),
  },
  // ----- 0050 (#114): refunds, transfers, pauses, follow-up tasks. Entity: the refund / transfer /
  // pause / follow-up task row. Reasons and notes are free text and stay on the row, never here.
  "refund.requested": {
    enrolmentId: z.uuid(),
    amountVnd: VND,
    /** Part of the agreed price no longer owed (refund.price_released_vnd). */
    releasedVnd: VND,
    endsEnrolment: z.boolean(),
    effectiveOn: DATE,
    /** Approved in the same call (refunds.approval_required off and a recording role). */
    approvedAtOnce: z.boolean(),
  },
  "refund.approved": {
    enrolmentId: z.uuid(),
    amountVnd: VND,
    releasedVnd: VND,
    endsEnrolment: z.boolean(),
    method: z.enum(PAYMENT_METHODS),
  },
  "refund.rejected": {
    enrolmentId: z.uuid(),
    amountVnd: VND,
  },
  "enrolment.transferred": {
    fromEnrolmentId: z.uuid(),
    toEnrolmentId: z.uuid(),
    kind: z.enum(TRANSFER_KINDS),
    toBranchId: z.uuid(),
    courseId: z.uuid(),
    carriedVnd: VND,
    releasedVnd: VND,
    transferOn: DATE,
    /**
     * Sessions carried to the new enrolment (courses sold by sessions); null for months. Not named
     * after "sessions": the generic sanitiser drops keys naming sign-in sessions.
     */
    carriedCount: COUNT.nullable(),
    /** Branch transfers only: the student's enquiry (lead; named "enquiry" because the sanitiser drops keys naming a lead) followed the student to the new branch. */
    enquiryMoved: z.boolean().optional(),
    /** Branch transfers only: the lead's salesperson did not work at the new branch and was taken off. */
    enquiryUnassigned: z.boolean().optional(),
  },
  "enrolment.paused": {
    enrolmentId: z.uuid(),
    startsOn: DATE,
    endsOn: DATE,
    /** Pause length in days (ends_on - starts_on + 1). */
    days: COUNT,
  },
  "enrolment.pause_changed": {
    enrolmentId: z.uuid(),
    /** The new end date (extended or shortened), absent when cancelled. */
    endsOn: DATE,
    cancelled: z.boolean(),
  },
  "follow_up_task.created": {
    enrolmentId: z.uuid(),
    kind: z.enum(FOLLOW_UP_TASK_KINDS),
    assignedUserId: z.uuid().nullable(),
    dueOn: DATE,
    /** Overdue tasks: the oldest unpaid due date (one task per episode). */
    overdueSince: DATE,
  },
  "follow_up_task.updated": {
    enrolmentId: z.uuid(),
    status: z.enum(FOLLOW_UP_TASK_STATUSES),
    assignedUserId: z.uuid().nullable(),
    dueOn: DATE,
    /** Whether an outcome was entered or changed (the text stays on the row). */
    outcomeRecorded: z.boolean(),
  },
  "follow_up_task.closed": {
    enrolmentId: z.uuid(),
    kind: z.enum(FOLLOW_UP_TASK_KINDS),
    /** Closed by the overdue job because nothing is overdue any more (vs by a manager). */
    automatic: z.boolean(),
  },
  "follow_up_task.escalated": {
    enrolmentId: z.uuid(),
    /** Who had the task before (NULL: unassigned). */
    previousUserId: z.uuid().nullable(),
    /** The branch manager (else the owner) it went to, who also got the in-app notice. */
    assignedUserId: z.uuid(),
    /** The oldest unpaid due date of the episode (no amount). */
    overdueSince: DATE,
  },
  "enrolment.overdue_override": {
    courseId: z.uuid(),
    /** The student's overdue amount the override was given for (app_student_overdue, 0056). */
    overdueVnd: VND,
    /** Due date of the oldest overdue instalment. */
    overdueSince: DATE,
    /** How many of the student's active enrolments are overdue. */
    overdueCount: COUNT,
    /** Required: the database guard (0056) refuses an override entry without it. */
    reasonCode: z.enum(OVERDUE_OVERRIDE_REASON_CODES),
  },
  // Commission rules (#151, migration 0057): restricted as commission. A month is its first day.
  "commission_rule.created": {
    kind: z.enum(COMMISSION_RULE_KINDS),
    courseId: z.uuid().nullable(),
    enrolmentKind: z.enum(COMMISSION_ENROLMENT_KINDS),
    /** Basis points (1250 = 12.5 %). */
    percentBp: z.number().int().min(1).max(10000).nullable(),
    amountVnd: VND.nullable(),
    thresholdVnd: VND.nullable(),
    fromMonth: DATE,
    toMonth: DATE.nullable(),
  },
  "commission_rule.ended": {
    kind: z.enum(COMMISSION_RULE_KINDS),
    fromMonth: DATE,
    /** The end month before and after the change (null = open-ended). */
    previousToMonth: DATE.nullable(),
    toMonth: DATE.nullable(),
  },
  "commission_rule.deleted": {
    kind: z.enum(COMMISSION_RULE_KINDS),
    courseId: z.uuid().nullable(),
    enrolmentKind: z.enum(COMMISSION_ENROLMENT_KINDS),
    percentBp: z.number().int().min(1).max(10000).nullable(),
    amountVnd: VND.nullable(),
    thresholdVnd: VND.nullable(),
    fromMonth: DATE,
    toMonth: DATE.nullable(),
  },
  // Commission statements (#153, migration 0072): restricted as commission. A month is its first
  // day. Line totals and the statement total may be negative (voids and refunds); revenue too.
  "commission_statement.built": {
    periodMonth: DATE,
    salesUserId: z.uuid(),
    /** The build created the statement (false: an existing draft was rebuilt). */
    created: z.boolean(),
    /** Lines that joined on this build, and on the statement after it. */
    addedLineCount: COUNT,
    lineCount: COUNT,
    /** Money credited on the statement (sum of base_vnd): the tier bonus is worked out from it. */
    revenueVnd: SIGNED_VND,
    linesTotalVnd: SIGNED_VND,
    tierRuleId: z.uuid().nullable(),
    tierBonusVnd: VND,
    totalVnd: SIGNED_VND,
    /** The statement's version after the build. */
    version: COUNT,
  },
  "commission_statement.discarded": {
    periodMonth: DATE,
    salesUserId: z.uuid(),
    /** Lines released (unfiled again) by the discard. */
    lineCount: COUNT,
    totalVnd: SIGNED_VND,
  },
  "commission_statement.approved": {
    periodMonth: DATE,
    salesUserId: z.uuid(),
    lineCount: COUNT,
    revenueVnd: SIGNED_VND,
    linesTotalVnd: SIGNED_VND,
    tierRuleId: z.uuid().nullable(),
    tierBonusVnd: VND,
    totalVnd: SIGNED_VND,
    /** The version the owner saw and approved (the statement's version after approval is this + 1). */
    version: COUNT,
  },
  "commission_statement.exported": {
    format: z.enum(["xlsx", "pdf"]),
    /** `statement`: one statement (entity = the statement); `month`: a month's statements of one branch (entity = the branch). */
    scope: z.enum(["statement", "month"]),
    periodMonth: DATE,
    statementCount: COUNT,
    /** The statement's salesperson (scope `statement`); null for a month export. */
    salesUserId: z.uuid().nullable(),
    /** A draft (not yet approved) statement was in the file. */
    includesDraft: z.boolean(),
  },
  // Sales targets (#150, migration 0075): restricted as commission. A month is its first day.
  // salesUserId null = the branch target. A figure that is not set is null (the other one is set).
  "sales_target.set": {
    month: DATE,
    salesUserId: z.uuid().nullable(),
    /** The row was created (false: an existing target was changed). */
    created: z.boolean(),
    revenueTargetVnd: VND.nullable(),
    enrolmentTarget: COUNT.nullable(),
    /** The figures before the change (both null when created). */
    previousRevenueTargetVnd: VND.nullable(),
    previousEnrolmentTarget: COUNT.nullable(),
    /** The row's version after the write. */
    version: COUNT,
  },
  "sales_target.cleared": {
    month: DATE,
    salesUserId: z.uuid().nullable(),
    previousRevenueTargetVnd: VND.nullable(),
    previousEnrolmentTarget: COUNT.nullable(),
  },
  // Promotions (#110, migration 0079): restricted as `promotion` (owner only). The terms after the
  // change; never the name's text. percentBp: basis points (1250 = 12.5 %).
  "promotion.created": PROMOTION_TERMS,
  "promotion.updated": {
    ...PROMOTION_TERMS,
    fields: fieldList(PROMOTION_AUDIT_FIELDS),
    /** The row's version after the write. */
    version: COUNT,
  },
  "promotion.activated": {
    previousStatus: z.enum(PROMOTION_STATUSES),
    timesUsed: COUNT,
    version: COUNT,
  },
  "promotion.withdrawn": { timesUsed: COUNT, version: COUNT },
  "promotion.deleted": {
    status: z.enum(PROMOTION_STATUSES),
    discountType: z.enum(PROMOTION_DISCOUNT_TYPES),
    percentBp: PERCENT_BP.nullable(),
    amountVnd: VND.nullable(),
    timesUsed: COUNT,
  },
  // Lead pipeline (#108, migration 0059). Key names avoid "lead" and "note": the generic sanitiser
  // drops keys naming a person (unless they end in Id) or free text.
  "lead.created": {
    /** Always the first stage (lead_initial_stage, 0051). */
    stage: z.enum(LEAD_STAGES),
    sourceId: z.uuid().nullable(),
    /** The salesperson set on creation (sales: themselves), null = unassigned. */
    assignedUserId: z.uuid().nullable(),
    /** A next follow-up date was given. */
    followUpSet: z.boolean(),
    /** A note was given (its text stays on the lead row). */
    memoSet: z.boolean(),
    /**
     * How the salesperson was chosen (#109): `self` = a salesperson took it, `chosen` = a manager
     * named one, `round_robin` = the next salesperson in turn, `none` = left unassigned (manual
     * mode, or round-robin found no active salesperson at the branch).
     */
    assignment: z.enum(["self", "chosen", "round_robin", "none"]),
  },
  "lead.moved": {
    /** The lead_stage_event row app_lead_move wrote. */
    eventId: z.uuid(),
    fromStage: z.enum(LEAD_STAGES),
    toStage: z.enum(LEAD_STAGES),
    lostReason: z.enum(LEAD_LOST_REASONS).nullable(),
    /** Moved to `enrolled` by the enrolment flow (markLeadEnrolled), not by hand. */
    automatic: z.boolean(),
    /** A note was given with the move (its text stays on the history row). */
    memoSet: z.boolean(),
    /** The next follow-up date was set, changed or cleared with the move. */
    followUpChanged: z.boolean(),
    /** The enrolment import (#271) that moved the lead, or whose undo moved it back. */
    importJobId: z.uuid(),
    /**
     * The trial place (class_enrolment) whose booking moved the lead to `trial`, or whose
     * attendance moved it to `trial_done` (#154, migration 0094; `automatic: true`).
     */
    trialPlaceId: z.uuid(),
    /** The placement test whose booking moved the lead to `placement_test` (#165, migration 0147; `automatic: true`). */
    placementTestId: z.uuid(),
  },
  "lead.list_viewed": {
    /** Leads shown on the page. */
    rows: COUNT,
    view: z.enum(["board", "list"]),
    /** Whether any filter (salesperson, source, follow-up, stage) was applied; never its values. */
    filtered: z.boolean(),
  },
  // Lead assignment (#109, migration 0061). Same key rules as the lead pipeline above.
  "lead.assigned": {
    /** The lead_stage_event row (kind `assignment`) app_lead_assign or the round-robin wrote. */
    eventId: z.uuid(),
    /** The salesperson before and after; null = unassigned. */
    fromUserId: z.uuid().nullable(),
    toUserId: z.uuid().nullable(),
    /**
     * `manual` = a manager chose (or cleared), `round_robin` = next in turn, `take` = a salesperson
     * took an unassigned lead, `transfer` = a branch transfer cleared a salesperson who does not
     * work at the new branch (defaults row 157).
     */
    mode: z.enum(["manual", "round_robin", "take", "transfer"]),
    /** A note was given (its text stays on the history row). */
    memoSet: z.boolean(),
  },
  // Renewals (#127, migration 0068). Entity = the renewal or the renewal_rule, branch = its branch.
  // Keys avoid "note" and person words: the generic sanitiser drops free text and person keys
  // unless they end in Id.
  "renewal_rule.saved": {
    courseId: z.uuid(),
    /**
     * The rule as saved: days before the end date (month courses) and the sessions-left threshold
     * (session courses; `leftThreshold` because "session" is a forbidden key part, sanitize.ts).
     */
    daysBeforeEnd: z.number().int().min(1).max(365).nullable(),
    leftThreshold: z.number().int().min(1).max(200).nullable(),
    nextCourseId: z.uuid().nullable(),
    /** A new row (true) or a change to the branch's existing rule (false). */
    created: z.boolean(),
  },
  "renewal_rule.deleted": {
    courseId: z.uuid(),
    /** What the rule was. */
    daysBeforeEnd: z.number().int().min(1).max(365).nullable(),
    leftThreshold: z.number().int().min(1).max(200).nullable(),
    nextCourseId: z.uuid().nullable(),
  },
  "renewal.list_viewed": {
    /** Renewals shown on the page. */
    rows: COUNT,
    /** Whether any filter (status, salesperson, course, due dates) was applied; never its values. */
    filtered: z.boolean(),
  },
  "renewal.created": {
    enrolmentId: z.uuid(),
    dueOn: DATE,
    dueReason: z.enum(RENEWAL_DUE_REASONS),
    salespersonUserId: z.uuid().nullable(),
    nextCourseId: z.uuid().nullable(),
  },
  "renewal.renewed": {
    enrolmentId: z.uuid(),
    renewedEnrolmentId: z.uuid(),
    /** Matched by the renewal job (true) or linked by hand by staff (false). */
    automatic: z.boolean(),
  },
  "renewal.marked_lost": {
    enrolmentId: z.uuid(),
    lostReason: z.enum(RENEWAL_LOST_REASONS),
    /** A note was given (its text stays on the renewal; required for `other`). */
    memoSet: z.boolean(),
  },
  "renewal.reopened": {
    enrolmentId: z.uuid(),
    fromStatus: z.enum(["renewed", "lost"]),
    /** Reopened by the renewal job because the renewing enrolment was cancelled (true) or by a manager (false). */
    automatic: z.boolean(),
    /** A manager reopened a renewed renewal: the enrolment taken off it (renewal.unlinked_enrolment_id; "link" is a forbidden key part), not matched again automatically. */
    detachedEnrolmentId: z.uuid().nullable(),
  },
  "renewal.closed": {
    enrolmentId: z.uuid(),
  },
  "renewal.contacted": {
    enrolmentId: z.uuid(),
    /** A note was given (its text stays on the renewal as the last contact note). */
    memoSet: z.boolean(),
    /** The open renewal task was marked done with the same note as its outcome. */
    taskDone: z.boolean(),
  },
  "renewal.updated": {
    enrolmentId: z.uuid(),
    /** Which fields changed. */
    fields: fieldList(["nextCourseId", "salespersonUserId"] as const),
    /** The values after the change (ids only). */
    nextCourseId: z.uuid().nullable(),
    salespersonUserId: z.uuid().nullable(),
  },
  "renewal.reminder_previewed": {
    enrolmentId: z.uuid(),
    /** The course the reminder offers (the renewal's next course, else the current one); null when none can be priced. */
    offerCourseId: z.uuid().nullable(),
    /** The type's sending mode when previewed (staff approval or automatic). */
    approvalMode: z.boolean(),
  },
  "student_report.list_viewed": {
    /** Which figure was opened: new enrolments, renewals, other re-enrolments or leavers. */
    kind: z.enum(STUDENT_REPORT_KINDS),
    /** The month of the figure (tenant calendar), `YYYY-MM`; absent = the whole range. */
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    /** Leavers only: the reason filtered on (`none` = no reason recorded); absent = every reason. */
    leavingReason: z.enum([...LEAVING_REASONS, "none"]),
    /** Active students only (#158): the list was narrowed to those with no consent recorded before the month end. Absent = every active student. */
    consent: z.enum(["missing"]),
    /** Opened from the course and level comparison (#505): the list was narrowed to one course or to the courses of one level (never the level text). */
    narrowedBy: z.enum(["course", "level"]),
    /** `narrowedBy: course`: the course. */
    courseId: z.uuid(),
    /** Students shown on the page for this entry's branch. */
    rows: COUNT,
    /** Branches in the query (one entry is written per branch). */
    branchCount: COUNT,
  },
  "student_report.exported": {
    /** First and last month of the range, `YYYY-MM` (tenant calendar). */
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    toMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    /** List rows of this entry's branch written to the file. */
    rows: COUNT,
    /** The lists had more rows than the export cap; the file holds the first ones. */
    truncated: z.boolean(),
    /** Branches the export covered; one entry per branch, the branch is the entry's entity. */
    branchCount: COUNT,
  },
  // Make-up credits (#125, migration 0082). Entity = the credit (`withheld`: the attendance mark).
  // Keys avoid "session" and "note" (sanitiser): the missed lesson is `classId` + `missedOn`.
  "makeup_credit.created": {
    enrolmentId: z.uuid(),
    studentId: z.uuid(),
    classId: z.uuid(),
    /** Local date of the missed session (tenant calendar). */
    missedOn: DATE,
    /** Last local day the credit can be used; null = no expiry. */
    validUntil: DATE.nullable(),
  },
  "makeup_credit.withheld": {
    enrolmentId: z.uuid(),
    studentId: z.uuid(),
    classId: z.uuid(),
    missedOn: DATE,
    reason: z.enum(MAKEUP_WITHHELD_REASONS),
    /** limit_reached only: unused credits held, and the limit then. */
    heldCount: COUNT.nullable(),
    maxHeld: COUNT.nullable(),
  },
  "makeup_credit.granted": {
    enrolmentId: z.uuid(),
    studentId: z.uuid(),
    classId: z.uuid(),
    missedOn: DATE,
    validUntil: DATE.nullable(),
    /** A reason was given (its text stays on the credit, never in the log). */
    reasonSet: z.boolean(),
  },
  "makeup_credit.expired": {
    enrolmentId: z.uuid(),
    studentId: z.uuid(),
    kind: z.enum(MAKEUP_CREDIT_KINDS),
    /** The last local day it could be used. */
    validUntil: DATE,
  },
  "makeup_credit.cancelled": {
    enrolmentId: z.uuid(),
    studentId: z.uuid(),
    classId: z.uuid(),
    missedOn: DATE,
    kind: z.enum(MAKEUP_CREDIT_KINDS),
  },
  // Make-up scheduling (#126, migration 0132). `target` says where the make-up is: `place` (a
  // one-day make-up place in `classId`; `placeId` = the class_enrolment row) or `booking` (a
  // separate make-up session, `roomBookingId`). `makeupOn` is its local day, `startsAt` its UTC
  // start. Keys avoid "session" and "note".
  "makeup_credit.scheduled": {
    enrolmentId: z.uuid(),
    studentId: z.uuid(),
    kind: z.enum(MAKEUP_CREDIT_KINDS),
    target: z.enum(["place", "booking"]),
    classId: z.uuid().nullable(),
    placeId: z.uuid().nullable(),
    roomBookingId: z.uuid().nullable(),
    makeupOn: DATE,
    startsAt: INSTANT,
    /** It was booked elsewhere before (a move). */
    moved: z.boolean(),
    /** Same syllabus lesson as the missed session (AC1 ordering). */
    sameLesson: z.boolean(),
    /** Placed past the class maximum (owner or branch manager, with a reason code). */
    overMaximum: z.boolean(),
    reasonCode: z.enum(OVERRIDE_REASON_CODES),
    /** A student clash was overridden (owner or branch manager); class sessions also get class.clash_overridden. */
    clashReason: z.enum(CLASH_OVERRIDE_REASON_CODES),
    /** Confirmation outcome: queued, no_consent or not_sent. */
    confirmation: z.enum(["queued", "no_consent", "not_sent"]),
    /** A reminder was filed for the day before. */
    reminderQueued: z.boolean(),
  },
  "makeup_credit.unscheduled": {
    enrolmentId: z.uuid(),
    studentId: z.uuid(),
    target: z.enum(["place", "booking"]),
    classId: z.uuid().nullable(),
    roomBookingId: z.uuid().nullable(),
    makeupOn: DATE,
    startsAt: INSTANT,
  },
  "makeup_credit.used": {
    enrolmentId: z.uuid(),
    studentId: z.uuid(),
    kind: z.enum(MAKEUP_CREDIT_KINDS),
    target: z.enum(["place", "booking"]),
    classId: z.uuid().nullable(),
    roomBookingId: z.uuid().nullable(),
    makeupOn: DATE,
  },
  "makeup_credit.released": {
    enrolmentId: z.uuid(),
    studentId: z.uuid(),
    kind: z.enum(MAKEUP_CREDIT_KINDS),
    target: z.enum(["place", "booking"]),
    classId: z.uuid().nullable(),
    roomBookingId: z.uuid().nullable(),
    makeupOn: DATE,
    /** The mark that released it: absent or excused (place), or not attended (booking). */
    mark: z.enum(["absent", "excused", "not_attended"]),
  },
  // Teacher pay rates (#141, migration 0089): restricted as pay. `scope` replaces the level's text
  // (free text stays on the row); amounts are whole đồng; days are the tenant's local dates.
  "pay_rate.created": {
    teacherId: z.uuid(),
    scope: z.enum(PAY_RATE_SCOPES),
    courseId: z.uuid().nullable(),
    unit: z.enum(PAY_RATE_UNITS),
    amountVnd: VND,
    effectiveFrom: DATE,
    /** Entered as "all branches": one rate (and one entry) per branch, `branchCount` of them. */
    allBranches: z.boolean(),
    branchCount: COUNT,
  },
  "pay_rate.changed": {
    teacherId: z.uuid(),
    scope: z.enum(PAY_RATE_SCOPES),
    courseId: z.uuid().nullable(),
    previousUnit: z.enum(PAY_RATE_UNITS),
    unit: z.enum(PAY_RATE_UNITS),
    previousAmountVnd: VND,
    amountVnd: VND,
    previousEffectiveFrom: DATE,
    effectiveFrom: DATE,
  },
  "pay_rate.deleted": {
    teacherId: z.uuid(),
    scope: z.enum(PAY_RATE_SCOPES),
    courseId: z.uuid().nullable(),
    unit: z.enum(PAY_RATE_UNITS),
    amountVnd: VND,
    effectiveFrom: DATE,
  },
  // Room bookings (#107, migration 0090): ids, UTC times, the purpose code and the head count;
  // never the note text (`fields` only says it changed).
  "room_booking.created": {
    roomId: z.uuid(),
    startsAt: INSTANT,
    endsAt: INSTANT,
    purpose: z.enum(ROOM_BOOKING_PURPOSES),
    peopleCount: COUNT,
    teacherId: z.uuid().nullable(),
  },
  "room_booking.updated": {
    fields: fieldList(["roomId", "startsAt", "endsAt", "purpose", "peopleCount", "teacherId", "note"] as const),
    /** True when the room or a time changed (a move, #107 AC4). */
    moved: z.boolean(),
    roomId: z.uuid(),
    startsAt: INSTANT,
    endsAt: INSTANT,
    peopleCount: COUNT,
    teacherId: z.uuid().nullable(),
    previousRoomId: z.uuid(),
    previousStartsAt: INSTANT,
    previousEndsAt: INSTANT,
  },
  "room_booking.cancelled": {
    roomId: z.uuid(),
    startsAt: INSTANT,
    endsAt: INSTANT,
    purpose: z.enum(ROOM_BOOKING_PURPOSES),
  },
  // Clash override (#100, migration 0092): codes, counts, ids and UTC instants only; never a class
  // or person name, the other branch's class, or free text.
  "class.clash_overridden": {
    reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES),
    via: z.enum(CLASH_OVERRIDE_VIA),
    /** Which overridable kinds were present (teacher, student). */
    kinds: z.array(z.enum(OVERRIDABLE_CLASH_KINDS)).min(1).max(OVERRIDABLE_CLASH_KINDS.length),
    /** Overridden clashes in all (one per proposed session and clashing item). */
    clashCount: COUNT,
    /** Teachers with an overridden clash (ids only). */
    teacherIds: z.array(z.uuid()).max(50),
    /** Students with an overridden clash (ids only). */
    studentIds: z.array(z.uuid()).max(500),
    /** Start (UTC) of the first and the last proposed session with an overridden clash. */
    firstStartsAt: INSTANT,
    lastStartsAt: INSTANT,
  },
  // Payroll periods and pay statements (#142, migration 0093): restricted as pay. Days are the
  // tenant's local dates; amounts whole đồng (a statement total may be negative: deductions);
  // counts of lines and sessions. Never names, notes or the lines themselves.
  "payroll_period.created": {
    startsOn: DATE,
    endsOn: DATE,
  },
  "payroll_period.status_changed": {
    startsOn: DATE,
    endsOn: DATE,
    previousStatus: z.enum(PAYROLL_PERIOD_STATUSES),
    status: z.enum(PAYROLL_PERIOD_STATUSES),
  },
  "payroll_period.deleted": {
    startsOn: DATE,
    endsOn: DATE,
  },
  // One entry per statement a build touched (a row of app_pay_build_statements).
  "pay_statement.built": PAY_STATEMENT_BUILD_METADATA,
  "pay_statement.rebuilt": PAY_STATEMENT_BUILD_METADATA,
  "pay_statement.discarded": {
    periodId: z.uuid(),
    teacherId: z.uuid(),
    /** `empty`: a recalculation left the draft with no line; `by_user`: discarded on the screen. */
    reason: z.enum(PAY_STATEMENT_DISCARD_REASONS),
    /** Lines the draft had when it was discarded, and their total. */
    lineCount: COUNT,
    totalVnd: SIGNED_VND,
  },
  // Trial lessons (#154, migration 0094): ids, the local day, the session's UTC start, the stage
  // move and the confirmation outcome; never a name, a phone or free text. `classId` + `trialOn`
  // name the lesson (a key with "session" would be dropped by the sanitiser).
  "trial.booked": {
    classId: z.uuid(),
    studentId: z.uuid(),
    /** The trial's local day (tenant time zone) = the place's joined_on = left_on. */
    trialOn: DATE,
    /** The booked session's start (UTC). */
    startsAt: INSTANT,
    /** The lead's stage before the booking, and whether the booking moved it to `trial`. */
    fromStage: z.enum(LEAD_STAGES),
    stageMoved: z.boolean(),
    confirmation: z.enum(TRIAL_CONFIRMATION_OUTCOMES),
    /** Placed past the class maximum (owner or branch manager, with a reason code; defaults row 24). */
    overMaximum: z.boolean(),
    reasonCode: z.enum(OVERRIDE_REASON_CODES),
  },
  "trial.cancelled": {
    classId: z.uuid(),
    studentId: z.uuid(),
    trialOn: DATE,
    startsAt: INSTANT,
    /** #399: released with its lesson (moved, cancelled, re-planned); absent when cancelled by hand. */
    cause: z.enum(TRIAL_RELEASE_CAUSES),
    /** #399: the follow-up date this release gave the lead (defaults row 412); absent when none was set. */
    dueOn: DATE,
  },
  // Review, approval and export (#143, migration 0097): restricted as pay. Never the adjustment's
  // note ("note" is a forbidden key token; the text stays on the line), names or line contents.
  "pay_statement.approved": {
    periodId: z.uuid(),
    teacherId: z.uuid(),
    lineCount: COUNT,
    /** Lines for taught sessions ("session" is a forbidden metadata key token). */
    taughtLineCount: COUNT,
    adjustmentLineCount: COUNT,
    /** The part's total as approved (sum of the lines; may be negative). */
    totalVnd: SIGNED_VND,
    /** The statement's version after approval (the version the approver saw + 1). */
    version: COUNT,
  },
  "pay_statement.adjustment_added": PAY_ADJUSTMENT_METADATA,
  "pay_statement.adjustment_removed": PAY_ADJUSTMENT_METADATA,
  "pay_statement.exported": {
    format: z.enum(PAY_STATEMENT_EXPORT_FORMATS),
    /** `period`: the period's statements as Excel (entity = the period); `statement`: one teacher's statement as PDF (entity = this branch's part). */
    scope: z.enum(PAY_STATEMENT_EXPORT_SCOPES),
    periodId: z.uuid(),
    /** The teacher (scope `statement`); null for a period export. */
    teacherId: z.uuid().nullable(),
    /** Statement parts and lines of this entry's branch in the file. */
    statementCount: COUNT,
    lineCount: COUNT,
    /** A draft (not yet approved) part of this branch was in the file. */
    includesDraft: z.boolean(),
    /** Branches the file covered; one entry per branch, the branch is the entry's branch. */
    branchCount: COUNT,
  },
  // Pay and commission report exports (#170, migration 0099): months and counts only.
  "pay_report.exported": PAY_COMMISSION_REPORT_EXPORT_METADATA,
  "commission_report.exported": PAY_COMMISSION_REPORT_EXPORT_METADATA,
  // Per-person breakdown of the same report (#414, migration 0157): months and counts only.
  "pay_report.people_viewed": PAY_COMMISSION_REPORT_PEOPLE_METADATA,
  "commission_report.people_viewed": PAY_COMMISSION_REPORT_PEOPLE_METADATA,
  // One-off session changes (#101, migration 0104): ids, UTC instants and codes; never the reason
  // note, a class or person name. Entity = the class_session; `changeId` = its schedule_change row.
  "class_session.moved": {
    classId: z.uuid(),
    changeId: z.uuid(),
    /** Which of the four changed (at least one). */
    fields: fieldList(["startsAt", "endsAt", "roomId", "teacherId"] as const),
    startsAt: INSTANT,
    endsAt: INSTANT,
    roomId: z.uuid().nullable(),
    teacherId: z.uuid().nullable(),
    previousStartsAt: INSTANT,
    previousEndsAt: INSTANT,
    previousRoomId: z.uuid().nullable(),
    previousTeacherId: z.uuid().nullable(),
    reasonCode: z.enum(SCHEDULE_CHANGE_REASON_CODES).nullable(),
    /** #102: the closure whose restore moved its replacement back (reason `closure_removed`). */
    holidayId: z.uuid(),
    /** #102 AC3: put back although it clashes (or without its room or teacher), flagged. */
    flagged: z.boolean(),
    problems: z.array(z.enum(SESSION_FLAG_PROBLEMS)).max(SESSION_FLAG_PROBLEMS.length),
  },
  "class_session.cancelled": {
    classId: z.uuid(),
    changeId: z.uuid(),
    startsAt: INSTANT,
    endsAt: INSTANT,
    reasonCode: z.enum(SCHEDULE_CHANGE_REASON_CODES),
    /** The replacement session added in the same save; null when the planner unticked it (#101 AC2). */
    replacementId: z.uuid().nullable(),
    /** The closure it was cancelled for: by the re-plan (#102), or by hand on a closed day with reason `center_closed` (#369); else absent. */
    holidayId: z.uuid(),
  },
  "class_session.added": {
    classId: z.uuid(),
    changeId: z.uuid(),
    kind: z.enum(SESSION_ADDED_KINDS),
    /** kind `replacement`: the cancelled session it makes up for. */
    replacesId: z.uuid().nullable(),
    sequenceNo: COUNT,
    startsAt: INSTANT,
    endsAt: INSTANT,
    roomId: z.uuid().nullable(),
    teacherId: z.uuid().nullable(),
    reasonCode: z.enum(SCHEDULE_CHANGE_REASON_CODES).nullable(),
    /** #102: the closure whose re-plan (replacement) or restore (one-off) added it. */
    holidayId: z.uuid(),
    /** #102 AC3: created although it clashes (or without the class's room or teacher), flagged. */
    flagged: z.boolean(),
    problems: z.array(z.enum(SESSION_FLAG_PROBLEMS)).max(SESSION_FLAG_PROBLEMS.length),
  },
  // Teacher availability (#103, migration 0105): the date, counts and weekdays; never times.
  "availability.saved": {
    /** First local day the saved week applies (tenant zone). */
    validFrom: DATE,
    /** `available` ranges and `day_off` days in the saved week. */
    rangeCount: COUNT,
    dayOffWeekdays: z.array(z.number().int().min(1).max(7)).max(7),
    /** Earlier rows closed the day before validFrom, and rows from validFrom on that were replaced. */
    endedCount: COUNT,
    replacedCount: COUNT,
    /** Scheduled classes of the teacher at the branch that the new week does not cover (warning only, AC4). */
    conflictCount: COUNT,
  },
  // Teacher leave (#104, migration 0106): dates, a part-day flag, counts and ids; never the reason
  // or a time of day. Keys avoid "session" and "note" (the sanitiser drops them).
  "leave.requested": {
    teacherId: z.uuid(),
    /** First and last local day of the leave (tenant zone). */
    startsOn: DATE,
    endsOn: DATE,
    /** A start time on the first day or an end time on the last day was given. */
    partDay: z.boolean(),
    /** Parts created (one per affected branch, or one at the home branch). */
    partCount: COUNT,
    /** Branches of the parts. */
    branchIds: z.array(z.uuid()).max(20),
    /** The teacher's lessons in the range when it was submitted (0 = the home-branch record part). */
    lessonCount: COUNT,
  },
  "leave.withdrawn": {
    teacherId: z.uuid(),
    startsOn: DATE,
    endsOn: DATE,
    /** Parts still pending (withdrawn with the request) and parts already decided. */
    pendingCount: COUNT,
    decidedCount: COUNT,
  },
  // Audit log viewer (#180, migration 0110): the filters used and paging only; never a search
  // text, a figure or anything the listed entries say. Dates are local days (tenant zone).
  "audit_log.viewed": {
    /** Filter: entries by this staff login. */
    userId: z.uuid(),
    /** Filter: entries of this action. */
    action: z.enum(AUDIT_ACTIONS),
    /** Filter: first and last local day. */
    from: DATE,
    to: DATE,
    /** Filter: entries at this branch. */
    branchId: z.uuid(),
    /** A page after the first was asked for (the cursor itself is not stored). */
    paged: z.boolean(),
  },
  // Leave decisions (#105, migration 0113): the decision, ids, dates and counts; never the reason,
  // the note or a time of day.
  "leave.decided": {
    teacherId: z.uuid(),
    leaveRequestId: z.uuid(),
    decision: z.enum(["approved", "declined"]),
    startsOn: DATE,
    endsOn: DATE,
    /** The teacher's lessons at the part's branch in the leave when it was decided. */
    lessonCount: COUNT,
    /** The manager wrote a note (its text is never logged). */
    explained: z.boolean(),
  },
  // Staff password reset (#179, migration 0114): an outcome code or a count only; never the
  // email, its HMAC, the IP bucket (the entry's ip_address holds the request's IP), the token or
  // the password.
  "auth.password_reset_requested": {
    outcome: z.enum(PASSWORD_RESET_REQUEST_OUTCOMES),
    /** Throttled by the per-IP limit across centers (#361), not by the center's own limits. */
    allCenters: z.literal(true).optional(),
  },
  "auth.password_reset": { devicesSignedOut: COUNT },
  // Substitutes (#106, migration 0115): ids, the lesson's UTC start and flags; never a name, a
  // level, another branch or free text. Keys avoid "session" and "note" (the sanitiser drops them).
  "substitute.assigned": {
    /** The class teacher of the lesson (unchanged by a substitution). */
    teacherId: z.uuid(),
    /** The substitute now, and the one replaced (null: the lesson had none). */
    substituteId: z.uuid(),
    previousSubstituteId: z.uuid().nullable(),
    /** The `schedule_change` row of kind `substitute` written with it. */
    changeId: z.uuid(),
    startsAt: INSTANT,
    /** The approved leave part that put the lesson on the needs-substitute list, if any. */
    leavePartId: z.uuid().nullable(),
    /** The substitute's home branch is not the lesson's branch (AC1 label). */
    otherBranch: z.boolean(),
    /** The lesson's branch was added to the substitute's branches by this assignment. */
    branchAdded: z.boolean(),
    /** The substitute was not among the suggestions (busy, unavailable or another level). */
    unsuggested: z.boolean(),
  },
  "substitute.removed": {
    teacherId: z.uuid(),
    previousSubstituteId: z.uuid(),
    changeId: z.uuid(),
    startsAt: INSTANT,
    leavePartId: z.uuid().nullable(),
  },
  // Class test sheets (#173, migration 0116): never a score, level, comment, scale label or student id.
  "class_assessment.created": CLASS_ASSESSMENT_METADATA,
  "class_assessment.updated": {
    ...CLASS_ASSESSMENT_METADATA,
    /** Fields that changed (names only). */
    fields: fieldList(CLASS_ASSESSMENT_AUDIT_FIELDS),
  },
  "class_assessment.deleted": CLASS_ASSESSMENT_METADATA,
  "class_assessment.results_saved": {
    ...CLASS_ASSESSMENT_METADATA,
    /** Results created by this save. */
    addedCount: COUNT,
    /** Existing results whose score, level or comment changed. */
    changedCount: COUNT,
    /** Results removed (a row cleared). */
    removedCount: COUNT,
  },
  // Closure re-plan (#102, migration 0117): the closure's dates and scope, counts; never a name.
  "holiday.sessions_replanned": {
    startDate: DATE,
    endDate: DATE,
    scope: HOLIDAY_SCOPE,
    classCount: COUNT,
    cancelledCount: COUNT,
    replacementCount: COUNT,
    /** Replacements created although they clash (or without the class's room or teacher), AC3. */
    flaggedCount: COUNT,
    /** Cancelled without a replacement: the class has no weekly slot left within the planning horizon. */
    noSlotCount: COUNT,
    /** Ids sent that were no longer affected (already cancelled, taught, attendance, class closed). */
    skippedCount: COUNT,
  },
  "holiday.sessions_restored": {
    /** The removed or shortened closure's dates before the change, and its scope then. */
    startDate: DATE,
    endDate: DATE,
    scope: HOLIDAY_SCOPE,
    classCount: COUNT,
    /** Replacements moved back to the original day. */
    movedBackCount: COUNT,
    /** One-off sessions added on the original day (the replacement was taught, had attendance or was gone). */
    addedCount: COUNT,
    flaggedCount: COUNT,
    skippedCount: COUNT,
  },
  "class_session.flag_cleared": {
    classId: z.uuid(),
    startsAt: INSTANT,
    /** When the re-plan flagged it. */
    flaggedAt: INSTANT,
    /** What the fresh check still found (empty: fixed elsewhere); teacher / student ones were overridden. */
    problems: z.array(z.enum(SESSION_FLAG_PROBLEMS)).max(SESSION_FLAG_PROBLEMS.length),
  },
  // Staff user administration (#77, migration 0118): roles, branch ids, statuses, field names and
  // counts; never the email, the name, the token or the password. Keys avoid "session", "user"
  // without an id suffix, "name" and "email" (the sanitiser drops them).
  "user.invited": {
    role: z.enum(STAFF_ROLES),
    /** The branches given (owners: none, they hold every branch). */
    branchIds: z.array(z.uuid()).max(50),
  },
  "user.invitation_resent": {},
  "user.invitation_accepted": {
    /** Sessions ended when the password was set (normally 0). */
    devicesSignedOut: COUNT,
  },
  "user.updated": {
    /** Fields that changed (names only). */
    fields: fieldList(USER_AUDIT_FIELDS),
  },
  "user.role_changed": {
    oldRole: z.enum(STAFF_ROLES),
    newRole: z.enum(STAFF_ROLES),
  },
  "user.branches_changed": {
    oldBranchIds: z.array(z.uuid()).max(50),
    newBranchIds: z.array(z.uuid()).max(50),
  },
  "user.deactivated": {
    /** `invited` or `active` before the change. */
    previousStatus: z.enum(USER_STATUSES),
    devicesSignedOut: COUNT,
  },
  "user.reactivated": {},
  // #144 (migration 0120): ids, the date and the syllabus offset; never names.
  "class.student_moved": {
    fromClassId: z.uuid(),
    toClassId: z.uuid(),
    /** The old roster row (its left date is the day before movedOn). */
    fromClassEnrolmentId: z.uuid(),
    enrolmentId: z.uuid(),
    studentId: z.uuid(),
    /** First day in the new class (local date). */
    movedOn: DATE,
    /**
     * Lessons skipped (> 0) or repeated (< 0) by the move, as shown and confirmed; null when the
     * classes' sessions are not linked to the syllabus (no comparison possible).
     */
    lessonGap: z.number().int().min(-1000).max(1000).nullable(),
    /** The new roster went past the class maximum (owner or branch manager, defaults row 24). */
    overMaximum: z.boolean(),
    /** #378: what became of the family message (named notice: keys containing "message" are dropped by the sanitiser) (queued, not_sent, disabled, no_consent, no_session). */
    familyNotice: z.enum(["queued", "not_sent", "disabled", "no_consent", "no_session"]),
    reasonCode: z.enum(OVERRIDE_REASON_CODES),
  },
  // Active-student usage counts (#182, migration 0121): never a count.
  "usage.recalculated": {
    /** The tenant-calendar month recalculated, `YYYY-MM`. */
    month: MONTH,
    /** `schedule`: the daily usage job; `manual`: a recalculation requested by the platform script. */
    trigger: z.enum(["schedule", "manual"]),
    /** Branch rows whose stored count changed (0 for a manual run that changed nothing). */
    changedBranchCount: COUNT,
  },
  // #145 (migration 0122): ids, statuses, dates and counts; never names or the entry's note.
  "waiting_list.added": {
    classId: z.uuid(),
    studentId: z.uuid(),
    /** The student's status when added: `lead` or `enrolled`. */
    status: z.enum(STUDENT_STATUSES),
    /** Waiting entries of the class after the add. */
    waitingCount: COUNT,
    /** This add brought the list to the class's minimum to open (the alert went out). */
    minimumReached: z.boolean(),
  },
  "waiting_list.withdrawn": { classId: z.uuid(), studentId: z.uuid() },
  "waiting_list.offered": {
    classId: z.uuid(),
    studentId: z.uuid(),
    /** With the opening (class.opening_confirmed) or by hand on the list. */
    via: z.enum(["opening", "manual", "next_level"]),
  },
  "waiting_list.offer_cleared": { classId: z.uuid(), studentId: z.uuid() },
  "waiting_list.placed": {
    classId: z.uuid(),
    studentId: z.uuid(),
    /** The roster row that placed the student. */
    classEnrolmentId: z.uuid(),
  },
  "class.opening_confirmed": {
    teacherId: z.uuid(),
    roomId: z.uuid(),
    startDate: DATE,
    /** Sessions generated (not `sessions`: the sanitiser drops keys naming a session). */
    created: COUNT,
    plannedEndDate: DATE.nullable(),
    /** Waiting entries marked as offered enrolment with it. */
    offered: COUNT,
  },
  "class.next_level_confirmed": {
    /** The class whose next level this is (class.preceding_class_id). */
    precedingClassId: z.uuid(),
    courseId: z.uuid(),
    /** The class was created by this confirmation (false: more students confirmed later). */
    created: z.boolean(),
    /** Created with its sessions (teacher and room free) or to be scheduled later (#145). */
    scheduleLater: z.boolean(),
    /** Students confirmed by this call (put on the waiting list, offered). */
    confirmed: COUNT,
    /** Renewals opened early (due reason next_level) and renewal follow-up tasks created by it. */
    renewalsOpened: COUNT,
    tasksCreated: COUNT,
  },
  // Message templates and approval (0143, #130): no text, recipient or (for messages) type.
  "message_template.saved": {
    type: z.enum(MESSAGE_TYPES),
    channel: z.enum(MESSAGE_TEMPLATE_CHANNELS),
    /** The new revision's number. */
    revision: z.number().int().min(1),
    /** The wording differs from the text in use before (override or built-in). Not `body…`: the sanitiser drops free-text keys. */
    wordingChanged: z.boolean(),
    /** The Zalo template id differs from the one in use before (Zalo only; always false for SMS). Not `zalo…`: the sanitiser drops such keys. */
    providerTemplateChanged: z.boolean(),
  },
  "message_template.reset": {
    type: z.enum(MESSAGE_TYPES),
    channel: z.enum(MESSAGE_TEMPLATE_CHANNELS),
    /** The override revision switched off. */
    revision: z.number().int().min(1),
  },
  "message.approved": {
    /** Part of "approve all" on the approval queue (false: approved one by one). */
    bulk: z.boolean(),
  },
  "message.discarded": {
    /** Part of "discard all" on the approval queue (false: discarded one by one). */
    bulk: z.boolean(),
  },
  // Placement tests (#165, migration 0147): ids, UTC instants, the stage move and changed field
  // names; never a score, level, comment, scale label, name or free text.
  "placement_test.booked": {
    studentId: z.uuid(),
    roomBookingId: z.uuid(),
    roomId: z.uuid(),
    teacherId: z.uuid().nullable(),
    startsAt: INSTANT,
    endsAt: INSTANT,
    /** The lead's stage before the booking, and whether the booking moved it to `placement_test`. */
    fromStage: z.enum(LEAD_STAGES),
    stageMoved: z.boolean(),
  },
  "placement_test.cancelled": {
    studentId: z.uuid(),
    roomBookingId: z.uuid(),
    startsAt: INSTANT,
  },
  "placement_test.result_saved": {
    studentId: z.uuid(),
    assessmentId: z.uuid(),
    /** True when this save created the result (false: an existing result changed). */
    created: z.boolean(),
    /** Fields that changed (names only); every entered field when created. */
    fields: fieldList(PLACEMENT_RESULT_AUDIT_FIELDS),
  },
  "placement_test.result_removed": {
    studentId: z.uuid(),
    assessmentId: z.uuid(),
  },
  // Vouchers and gifts (#148, migration 0148): restricted as `tuition`. Values, dates, limits and
  // ids; never the voucher code or a gift's description.
  "voucher.created": {
    discountType: z.enum(PROMOTION_DISCOUNT_TYPES),
    percentBp: PERCENT_BP.nullable(),
    amountVnd: VND.nullable(),
    expiresOn: DATE,
    usageLimit: COUNT,
    /** How many codes the same form created (1 for a single code). */
    batchCount: COUNT.optional(),
  },
  "voucher.updated": {
    fields: fieldList(VOUCHER_AUDIT_FIELDS),
    expiresOn: DATE,
    usageLimit: COUNT,
    status: z.enum(VOUCHER_STATUSES),
    usedCount: COUNT,
    /** The row's version after the write. */
    version: COUNT,
  },
  "voucher.withdrawn": { usedCount: COUNT, version: COUNT },
  "voucher.deleted": {
    discountType: z.enum(PROMOTION_DISCOUNT_TYPES),
    percentBp: PERCENT_BP.nullable(),
    amountVnd: VND.nullable(),
    usageLimit: COUNT,
  },
  "enrolment_gift.recorded": {
    enrolmentId: z.uuid(),
    /** The gift's value if known (whole đồng). */
    valueVnd: VND.nullable(),
    promotionId: z.uuid().nullable(),
    voucherId: z.uuid().nullable(),
  },
  "enrolment_gift.given": { enrolmentId: z.uuid() },
  "enrolment_gift.removed": { enrolmentId: z.uuid(), valueVnd: VND.nullable() },
  // Referrals (#149, migration 0149): restricted as `tuition`. Ids, the reward kind and value; never
  // a guardian's or student's name or phone, nor the voucher code (a usable discount).
  "referral.recorded": { studentId: z.uuid(), referringGuardianId: z.uuid() },
  "referral.guardian_changed": {
    studentId: z.uuid(),
    previousGuardianId: z.uuid(),
    referringGuardianId: z.uuid(),
    /** The row's version after the write. */
    version: COUNT,
  },
  "referral.removed": { studentId: z.uuid(), referringGuardianId: z.uuid() },
  "referral.rewarded": {
    studentId: z.uuid(),
    referringGuardianId: z.uuid(),
    rewardKind: z.enum(REFERRAL_REWARD_KINDS),
    /** The discount (whole đồng); null for a gift. */
    rewardValueVnd: VND.nullable(),
    /** The single-use voucher created for a discount; null for a gift. */
    voucherId: z.uuid().nullable(),
    /** The payment that triggered the reward. */
    paymentId: z.uuid(),
    /** The follow-up task created for the referring family's salesperson. */
    followUpTaskId: z.uuid(),
    /** Its assignee; null = unassigned (the branch's managers see it). */
    assignedUserId: z.uuid().nullable(),
  },
  "referral.list_viewed": {
    /** Referrals shown on the page. */
    rows: COUNT,
    /** Whether a status or branch filter was applied; never its values. */
    filtered: z.boolean(),
  },
  // Manual discounts (#147, migration 0151): restricted as `discount`. Ids, amounts and revisions;
  // never the reason or the decision note (free text).
  "discount_request.proposed": { enrolmentId: z.uuid(), requestedAmountVnd: VND },
  "discount_request.approved": {
    enrolmentId: z.uuid(),
    requestedAmountVnd: VND,
    decidedAmountVnd: VND,
    /** The enrolment_price revision written for the approval, and the agreed prices around it. */
    priceRevision: COUNT,
    previousAgreedPriceVnd: VND,
    agreedPriceVnd: VND,
  },
  "discount_request.declined": { enrolmentId: z.uuid(), requestedAmountVnd: VND },
  "discount_request.withdrawn": { enrolmentId: z.uuid(), requestedAmountVnd: VND },
  // 0158 (#489): ids only (the closing caller may be a role that reads no request amount).
  "discount_request.closed": { enrolmentId: z.uuid() },
  // Data export (0152, #181): counts and sizes only; never a table's content or a file name.
  "data_export.requested": {},
  "data_export.completed": {
    /** CSV files (one per exported table) in the ZIP. */
    tableCount: COUNT,
    /** Uploaded files copied into the ZIP. */
    fileCount: COUNT,
    /** Size of the ZIP in bytes. */
    byteSize: z.number().int().nonnegative(),
  },
  "data_export.failed": { errorCode: z.enum(DATA_EXPORT_ERRORS) },
  "data_export.downloaded": {},
  // Merging duplicate records (0153, #171): ids and field names only, never values.
  "student.merged": {
    /** The record_merge row. */
    mergeId: z.uuid(),
    /** The student merged into the entry's student (now status `merged`). */
    mergedStudentId: z.uuid(),
    /** Empty when every value of the kept record was kept. */
    fieldsFromMerged: z.array(z.enum(STUDENT_MERGE_FIELDS)).max(STUDENT_MERGE_FIELDS.length),
  },
  "guardian.merged": {
    mergeId: z.uuid(),
    mergedGuardianId: z.uuid(),
    fieldsFromMerged: z.array(z.enum(GUARDIAN_MERGE_FIELDS)).max(GUARDIAN_MERGE_FIELDS.length),
  },
  // Incoming messages (0186, #135): counts and codes only.
  "inbound_message.list_viewed": {
    /** Messages shown on the page. */
    rows: COUNT,
  },
  "inbound_message.reviewed": {
    status: z.enum(INBOUND_MESSAGE_STATUSES),
  },
  "guardian.channel_linked": {
    channel: z.enum(CREDENTIAL_CHANNELS),
    /** What tied the Zalo user to the parent (0187). Entries before 0187 have none. */
    via: z.enum(GUARDIAN_LINK_SOURCES),
  },
  // Linking families to Zalo (0187, #137): codes only.
  "guardian.channel_unlinked": {
    channel: z.enum(CREDENTIAL_CHANNELS),
    /** `account_changed`: the operator connected another Official Account (`pnpm zalo:connect`). */
    reason: z.enum(["staff", "account_changed"]),
  },
  "guardian.link_code_created": {
    channel: z.enum(CREDENTIAL_CHANNELS),
  },
  // The review queue of parents' messages (0191, #134): counts and codes only.
  "absence_review.list_viewed": {
    /** Items shown on the page. */
    rows: COUNT,
  },
  "absence_review.viewed": {
    /** Messages shown, later replies included. */
    shownCount: COUNT,
  },
  "absence_review.dismissed": {
    /** Later replies closed with it. */
    laterCount: COUNT,
  },
  // Another Official Account (0192, #137). The account ids are the center's own and public (`https://zalo.me/<id>`),
  // never a person's; the old one is kept nowhere else.
  "message_channel.account_changed": {
    channel: z.enum(CREDENTIAL_CHANNELS),
    previousAccountId: CHANNEL_ACCOUNT_ID,
    accountId: CHANNEL_ACCOUNT_ID,
    /** Parents whose link ended with the change ("link" is not allowed in a key: isForbiddenMetadataKey). */
    endedCount: COUNT,
  },
  // Platform support access (0194, #185): codes and times only. The database functions write these entries.
  "support.requested": { reasonCode: z.enum(SUPPORT_REASON_CODES), minutes: COUNT },
  "support.withdrawn": { endReason: z.enum(SUPPORT_END_REASONS) },
  "support.approved": {},
  "support.declined": {},
  "support.approval_cancelled": {},
  "support.opened": { expiresAt: z.iso.datetime() },
  "support.viewed": { view: z.enum(SUPPORT_VIEW_CODES) },
  "support.refused": {
    /** Null: a screen that does not exist (the code asked for is not stored). */
    view: z.enum(SUPPORT_VIEW_CODES).nullable(),
    refusal: z.enum(SUPPORT_REFUSALS),
  },
  "support.ended": { endReason: z.enum(SUPPORT_END_REASONS) },
} as const satisfies Record<AuditAction, MetadataShape>;

export type AuditMetadataValidation = {
  /** Listed keys with valid values. */
  data: Record<string, unknown>;
  /** Keys that were not listed for the action or whose value did not match. Never values. */
  dropped: string[];
};

/** Keeps only the keys `action` allows, with values of the allowed shape. Never throws. */
export function validateAuditMetadata(action: AuditAction, input: unknown): AuditMetadataValidation {
  const data: Record<string, unknown> = {};
  const dropped: string[] = [];
  if (input === undefined || input === null) return { data, dropped };
  if (typeof input !== "object" || Array.isArray(input)) return { data, dropped: ["<root>"] };
  const shape: MetadataShape = AUDIT_METADATA_SCHEMAS[action];
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    const schema = Object.hasOwn(shape, key) ? shape[key] : undefined;
    // Do not echo an unlisted key that is not identifier-shaped: it may be personal data.
    const label = /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key) ? key : "<invalid key>";
    if (!schema) {
      dropped.push(label);
      continue;
    }
    const parsed = schema.safeParse(value);
    if (parsed.success) data[key] = parsed.data;
    else dropped.push(label);
  }
  return { data, dropped };
}

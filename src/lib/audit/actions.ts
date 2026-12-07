// The closed list of audit actions and entity types. Audit code takes these types only, so
// later code cannot write free-text actions; add new names here in the PR that needs them.
// Naming: `<area>.<verb or event>`, lowercase with underscores, past events.
// The database has the same list (CHECK audit_log_action_check): a new action also needs a
// migration (architect); tests/db/audit-actions.test.ts fails until both agree.

export const AUDIT_ACTIONS = [
  /** A staff member signed in. Actor = the user. */
  "auth.sign_in",
  /** A staff member signed out (session deleted on the server). Actor = the user. */
  "auth.sign_out",
  /** A sign-in attempt failed. Actor = the account if the email matched one, else `anonymous`. */
  "auth.sign_in_failed",
  /** A request was refused because the role or branch does not allow it (HTTP 403). */
  "permission.denied",
  /** Development/demo seed created a sample tenant (scripts/db/seed-lib.mts). Actor = system. */
  "seed.created",
  /** An import file was uploaded and its job created (issue #27). Entity = the import job. */
  "import.uploaded",
  /**
   * The import check ran (issue #27): rows validated and matched against existing students
   * and guardians across the tenant (app_import_match_students). Entity = the import job.
   */
  "import.checked",
  /** The import error file (.xlsx of error and warning rows) was downloaded. Entity = the import job. */
  "import.error_file_downloaded",
  /**
   * An import was saved (issue #28): its students, guardians and links were written in one
   * transaction with the job set to `committed`. Entity = the import job. Counts only.
   */
  "import.committed",
  /**
   * An import row filled empty fields of an existing student (issue #28 AC4, "update
   * existing"). Entity = the existing `student`; metadata names the job and the fields
   * (IMPORT_FILLABLE_FIELDS), never their values.
   */
  "import.student_filled",
  /**
   * A course was added to the catalogue (issue #29). Entity = the `course`; metadata: the
   * number of branches where it is offered.
   */
  "course.created",
  /**
   * A course's details, offers or status changed (issue #29; deactivation is a `status`
   * change). Entity = the `course`; metadata: the changed field names (COURSE_AUDIT_FIELDS),
   * never their values.
   */
  "course.updated",
  /**
   * The owner changed a course's list price (issue #29 AC2). Entity = the `course`; metadata:
   * old fee (null when there was none) and new fee in VND. A list price is not personal data.
   */
  "course.fee_changed",
  /**
   * A parent or student signed in to the portal (issue #43, ADR 0010). Actor = `anonymous`
   * (portal accounts are not staff); entity = the `portal_account`.
   */
  "portal.sign_in",
  /**
   * A portal sign-in failed (wrong or expired code, too many tries, not eligible, account
   * disabled, phone conflict). Actor = `anonymous`; entity = the `portal_account` when known.
   */
  "portal.sign_in_failed",
  /** A portal session was ended by its holder. Actor = `anonymous`; entity = the `portal_account`. */
  "portal.sign_out",
  /**
   * A portal account moved to its holder's new phone at sign-in (staff had changed the
   * holder's phone; issue #64). Actor = `anonymous`; entity = the `portal_account`. Masked old
   * phone (absent when the account was detached) and masked new phone.
   */
  "portal.phone_moved",
  /**
   * A portal account was detached from a phone its holder no longer has, because another
   * holder signed in with that phone (issue #64). Actor = `anonymous`; entity = the detached
   * `portal_account`; masked phone it lost.
   */
  "portal.account_detached",
  /**
   * Office staff loaded the student list (issue #32): names, dates of birth and parent phones
   * of minors. One entry per list load, not per row (ADR 0007 step 5). Entity = the branch
   * listed, or the tenant for several branches. Counts only, never the search text.
   */
  "student.list_viewed",
  /** Office staff opened a student's profile (issue #32 AC8). Entity = the `student`. */
  "student.viewed",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/**
 * What an entry is about (`audit_log.entity_type`). Table names for stored records; add a
 * table here when its slice first audits it.
 */
export const AUDIT_ENTITY_TYPES = [
  "tenant",
  "branch",
  "app_user",
  "user_branch",
  "tenant_setting",
  "session",
  "import_job",
  "portal_account",
  "student",
  "course",
] as const;

export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

/**
 * Student fields an import may fill on an existing student (`import.student_filled`
 * metadata.fields, issue #28 AC4): only fields that were empty are filled. Field names, never
 * values; `phone` is the student's own phone.
 */
export const IMPORT_FILLABLE_FIELDS = ["dateOfBirth", "school", "grade", "level", "learningGoal", "phone"] as const;

export type ImportFillableField = (typeof IMPORT_FILLABLE_FIELDS)[number];

/**
 * Course fields named in `course.updated` metadata.fields (issue #29). `branches` = the set of
 * branches where the course is offered changed; `status` covers deactivation. Names only.
 */
export const COURSE_AUDIT_FIELDS = [
  "name",
  "level",
  "billingUnit",
  "sessionCount",
  "monthCount",
  "sessionMinutes",
  "branches",
  "status",
] as const;

export type CourseAuditField = (typeof COURSE_AUDIT_FIELDS)[number];

/** Why a sign-in failed (`auth.sign_in_failed` metadata.reason). Never the password itself. */
export const SIGN_IN_FAILURE_REASONS = [
  "unknown_account",
  "wrong_password",
  "account_disabled",
  "rate_limited",
  "invalid_code",
  "code_expired",
] as const;

export type SignInFailureReason = (typeof SIGN_IN_FAILURE_REASONS)[number];

/**
 * Portal sign-in failures (`portal.sign_in_failed` metadata.reason): the staff reasons plus the
 * portal outcomes of app_portal_open_account() (ADR 0010). Metadata only: login_attempt.reason
 * keeps SIGN_IN_FAILURE_REASONS (its CHECK), portal sign-in does not write login_attempt.
 */
export const PORTAL_SIGN_IN_FAILURE_REASONS = [
  ...SIGN_IN_FAILURE_REASONS,
  "not_eligible",
  "phone_conflict",
] as const;

export type PortalSignInFailureReason = (typeof PORTAL_SIGN_IN_FAILURE_REASONS)[number];

/**
 * How a person signed in (0004-auth): the same values as `session.auth_method`
 * (`AUTH_METHODS` in src/db/schema.ts is this list), so audit metadata and sessions agree.
 */
export const SIGN_IN_METHODS = ["password", "otp_sms", "otp_zalo", "portal_link"] as const;

export type SignInMethod = (typeof SIGN_IN_METHODS)[number];

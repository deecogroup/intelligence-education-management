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
] as const;

export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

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

/** How a person signed in (0004-auth). */
export const SIGN_IN_METHODS = ["password", "one_time_code", "portal_link"] as const;

export type SignInMethod = (typeof SIGN_IN_METHODS)[number];

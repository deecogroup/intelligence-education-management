import { appErrorOf, type AppError, type ErrorCode } from "@/lib/errors";

// What the import wizard shows when a check or commit answer fails (#70). Pure, so it is unit
// tested without a browser; the steps turn the result into text with next-intl:
// "forbidden" → import.errors.forbidden, "fallback" → the step's own generic text, an AppError
// → `errors.<code>` with its meta.

export type StepErrorText = AppError | "forbidden" | "fallback";

export type CommitErrorView = {
  text: StepErrorText;
  /** Going back to step 3 runs the check again (the stored check no longer holds). */
  recheck: boolean;
  /** The confirm button stays disabled: committing again cannot succeed. */
  final: boolean;
};

/** Codes after which staff go back, check again and can then commit. */
const RECHECK: ReadonlySet<ErrorCode> = new Set([
  "import.check_changed",
  "import.overdue_blocked",
  "import.check_first",
  // A syllabus lesson was taught since the check: the new check offers append only (#91).
  "import.lessons_taught",
]);
/** Codes that staff fix in step 3 (choose skip / create / fill) before committing again. */
const FIX_IN_CHECK: ReadonlySet<ErrorCode> = new Set([
  "import.blocking",
  "import.nothing_to_import",
  // Syllabus import: choose append or replace, then commit again (#91).
  "import.mode_required",
  // Syllabus imports: skip rows or choose replace, then commit again.
  "import.too_many_lessons",
  // Class imports (#177): choose the reason for the file's clashes or past-maximum classes, then commit again.
  "import.reason_required",
]);
/** Codes that may pass when simply tried again. */
const RETRY: ReadonlySet<ErrorCode> = new Set([
  "rate_limited",
  "conflict.stale",
  // The owner fixes the malformed overdue setting, then the same commit can pass.
  "import.overdue_setting_invalid",
]);

/**
 * Step 4 (commit). Every known code shows its own text; only an unknown code, a body that is
 * not a 0007 error or a 5xx shows import.commit_failed ("nothing was saved"): a 5xx is where
 * the commit's transaction was rolled back.
 */
export function commitErrorView(status: number, body: unknown): CommitErrorView {
  if (status === 403) return { text: "forbidden", recheck: false, final: true };
  if (status === 401) return { text: { code: "auth.unauthenticated" }, recheck: false, final: true };
  const error = appErrorOf(body);
  if (!error || status >= 500) return { text: "fallback", recheck: false, final: true };
  if (RECHECK.has(error.code)) return { text: error, recheck: true, final: false };
  if (FIX_IN_CHECK.has(error.code) || RETRY.has(error.code)) return { text: error, recheck: false, final: false };
  return { text: error, recheck: false, final: true };
}

/**
 * Step 3 (check, rows, row actions). A known code shows its own text (e.g. import.no_mapping,
 * import.file_missing, import.file_changed, import.action_not_allowed); anything else shows the
 * step's generic text (import.errors.checkFailed).
 */
export function checkErrorText(status: number, body: unknown): StepErrorText {
  if (status === 403) return "forbidden";
  if (status === 401) return { code: "auth.unauthenticated" };
  if (status >= 500) return "fallback";
  return appErrorOf(body) ?? "fallback";
}

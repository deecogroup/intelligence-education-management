import "server-only";
import { z } from "zod";
import { withTenant, type Tx } from "@/db";
import { isSameOriginRequest, type StaffContext, type StaffSession } from "@/lib/auth";
import { limitUserRequest } from "@/lib/auth/user-request-limit";
import { errorResponse, type ErrorCode } from "@/lib/errors";
import type { MappingProblem } from "./mapping";
import type { ParseErrorCode } from "./parse";
import { authorizeImportAnywhere } from "./rights";
import { importDeps } from "./runtime";
import type { ImportDeps } from "./service";

// Shared part of the import job Route Handlers (0007 entry point order). Each handler runs
// inside handleStaffRoute(), checks the feature flag and calls requireStaffRoute() itself
// (401), then hands the session here: same-origin check for writes, role check (403,
// audited), uuid job id, then one withTenant transaction. The service re-checks role × the
// job's stored branch with authorize() (ForbiddenError, 403 and audited by handleStaffRoute).

// Every error answers the 0007 shape `{ error: { code, fields?, meta? } }` (errorResponse() in
// src/lib/errors.ts); the client shows `t(`errors.${code}`, meta)`.

/** Service reasons (camelCase, in the service results) → import domain codes. */
const REASON_CODES = {
  checkChanged: "import.check_changed",
  checkFirst: "import.check_first",
  notEditable: "import.not_editable",
  noMapping: "import.no_mapping",
  fileMissing: "import.file_missing",
  fileChanged: "import.file_changed",
  blocking: "import.blocking",
  nothingToImport: "import.nothing_to_import",
  actionNotAllowed: "import.action_not_allowed",
  teacherNotCandidate: "import.teacher_not_candidate",
  corrections: "import.corrections_invalid",
  notUndoable: "import.not_undoable",
  undoBlocked: "import.undo_blocked",
  lessonsTaught: "import.lessons_taught",
  modeRequired: "import.mode_required",
  tooManyLessons: "import.too_many_lessons",
  reasonRequired: "import.reason_required",
} as const satisfies Record<string, ErrorCode>;

export type ImportFailureReason = keyof typeof REASON_CODES;

/** Upload parse failures → import domain codes. */
const PARSE_CODES = {
  tooLarge: "import.too_large",
  tooManyRows: "import.too_many_rows",
  empty: "import.empty",
  unsupportedType: "import.unsupported_type",
  unreadable: "import.unreadable",
  noHeader: "import.no_header",
} as const satisfies Record<ParseErrorCode, ErrorCode>;

export function parseErrorResponse(code: ParseErrorCode): Response {
  return errorResponse(PARSE_CODES[code]);
}

/** A rejected column mapping (422), with the fields concerned as comma-separated keys. */
export function mappingErrorResponse(problem: MappingProblem): Response {
  switch (problem.code) {
    case "missingRequired":
      return errorResponse("import.missing_required", { meta: { fields: problem.fields.join(",") } });
    case "missingStudentKey":
      return errorResponse("import.missing_student_key");
    case "duplicateField":
      return errorResponse("import.duplicate_field", { meta: { fields: problem.fields.join(",") } });
    default:
      return errorResponse("import.invalid_mapping", { meta: { problem: problem.code } });
  }
}

export async function importJobRoute(
  request: Request,
  session: StaffSession,
  jobId: string,
  /** `write`: a read (GET) that still needs the import write role (e.g. the undo check). */
  /** `limited`: heavy work, counted against the user's import limit (#575, ADR 0021). */
  opts: { mutating: boolean; write?: boolean; limited?: boolean },
  fn: (deps: ImportDeps, ctx: StaffContext, tx: Tx) => Promise<Response>,
): Promise<Response> {
  // Mutating Route Handler: refuse pages of another origin, including other centers (0004 §7).
  // This 403 is not audited on purpose (see isSameOriginRequest()).
  if (opts.mutating && !isSameOriginRequest(request.headers)) return errorResponse("auth.forbidden");
  // Roles that never import get 403 before the lookup (row-level security would answer 404).
  // Payment imports (#87) are tuition data: the accountant passes here, HR and teachers do not;
  // the service checks the job's kind and branch (and payments.record_roles) after the lookup.
  authorizeImportAnywhere(session, opts.mutating || opts.write ? "write" : "read", { type: "import_job" });
  if (!z.uuid().safeParse(jobId).success) return errorResponse("not_found");
  const ctx = session.ctx;
  if (opts.limited) {
    const limited = await limitUserRequest(request, ctx, "import");
    if (limited) return limited;
  }
  return withTenant(ctx, (tx) => fn(importDeps(tx, request.headers), ctx, tx));
}

/**
 * Answers a failed service result: its reason's domain code when there is one, otherwise
 * not_found (404, also for rows hidden by row-level security) or import.not_editable (409).
 */
export function failure(result: { status: 404 | 409 | 422; reason?: ImportFailureReason }): Response {
  if (result.reason) return errorResponse(REASON_CODES[result.reason]);
  return errorResponse(result.status === 404 ? "not_found" : result.status === 409 ? "import.not_editable" : "validation.invalid");
}

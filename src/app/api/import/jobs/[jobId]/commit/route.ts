import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { SYLLABUS_IMPORT_MODES } from "@/db/schema";
import { withTenant } from "@/db";
import { CommitConflict, commitImport, markImportFailed } from "@/features/import/commit";
import { failure, importJobRoute } from "@/features/import/route-support";
import { analyzeAfterLargeImport } from "@/features/import/analyze";
import { importDeps, importWizardEnabled } from "@/features/import/runtime";
import { CLASH_OVERRIDE_REASON_CODES, OVERRIDE_REASON_CODES } from "@/lib/audit/actions";
import { requireStaffRoute } from "@/lib/auth";
import { PAYMENT_IMPORT_DB_ERRORS } from "@/modules/records";
import { errorResponse } from "@/lib/errors";
import { isMergedRecordRefusal } from "@/lib/sql/merged-record";
import { handleStaffRoute, isForbiddenError } from "@/lib/permissions";

// Import wizard step 4 (#28): save a checked job's students, parents and sibling links. One
// transaction, all or nothing (AC5): a failed write rolls everything back, and the job is then
// marked failed in a transaction of its own so staff see what happened.
export function POST(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/commit">) {
  return handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    if (!importWizardEnabled()) return errorResponse("not_found");
    const { jobId } = await params;
    const t = await getTranslations({ locale: "vi", namespace: "import" });
    const labels = { guardianFallbackName: (name: string) => t("commit.guardianFallbackName", { name }) };
    // Read before the tenant transaction opens; the same-origin and role checks follow in importJobRoute.
    const body = await readBody(request);
    let created = 0;
    try {
      const response = await importJobRoute(request, session, jobId, { mutating: true, limited: true }, async (deps, ctx) => {
        if (!body.success) return errorResponse("validation.invalid");
        const result = await commitImport(deps, ctx, { jobId, syllabusMode: body.data.syllabusMode, classOverride: body.data.classOverride }, labels);
        if (result.ok) created = result.counts.created;
        return result.ok ? Response.json({ counts: result.counts }) : failure(result);
      });
      // The commit transaction has finished: refresh planner statistics after a large import (#534).
      if (response.ok) await analyzeAfterLargeImport(session.ctx, created);
      return response;
    } catch (e) {
      if (isForbiddenError(e)) throw e;
      // A record changed under the commit (rolled back): check again, nothing to mark.
      if (e instanceof CommitConflict) return errorResponse("import.check_changed");
      // Syllabus replace (#91): a replaced lesson was taught or reported after the check (the
      // foreign key refused its delete; rolled back). Check again: only append is offered then.
      if (sqlState(e) === "23503" && LESSON_IN_USE.has(constraintName(e) ?? "")) return errorResponse("import.lessons_taught");
      // Payment imports (#87): an enrolment removed or moved since the check (rolled back): check again.
      if (sqlState(e) === "23503" && constraintName(e) === PAYMENT_IMPORT_DB_ERRORS.enrolmentNotFound) return errorResponse("import.check_changed");
      // Enrolment imports (#120): a student became overdue after the check and the importer is not
      // the owner or a branch manager (enrolment_overdue_block, rolled back): check again.
      if (sqlState(e) === "23514" && constraintName(e) === "enrolment_overdue_block") return errorResponse("import.overdue_blocked");
      // The center's payments.overdue_blocks_enrolment is stored malformed: the guard's reader
      // raises 22023 on every enrolment insert (rolled back). Saving the setting again fixes it.
      if (sqlState(e) === "22023" && errorMessage(e).includes("payments.overdue_blocks_enrolment")) return errorResponse("import.overdue_setting_invalid");
      // The role or branch right changed under the commit (the database checked it again).
      if (sqlState(e) === "42501" && constraintName(e) === PAYMENT_IMPORT_DB_ERRORS.role) return errorResponse("auth.forbidden");
      // Lost a race (a code or a parent phone saved by someone else meanwhile, a serialization
      // failure or deadlock): rolled back and safe to retry after checking again.
      if (RETRYABLE.has(sqlState(e) ?? "")) {
        // Constraint name only (no values), to spot a clash that is not a race and would repeat.
        console.warn("import commit lost a race; staff check again", sqlState(e), constraintName(e) ?? "");
        return errorResponse("import.check_changed");
      }
      // A student or parent in the file was merged into another record under the commit (migration
      // 0159, rolled back): check again, nothing to mark failed.
      if (isMergedRecordRefusal(e)) return errorResponse("import.check_changed");
      console.error("import commit failed; nothing was saved", e instanceof Error ? e.name : "unknown");
      await withTenant(session.ctx, (tx) => markImportFailed(importDeps(tx, request.headers), session.ctx, { jobId }));
      return errorResponse("import.commit_failed");
    }
  });
}

/**
 * Optional JSON body: `{ syllabusMode: "append" | "replace" }` for a syllabus import (#91);
 * `{ classOverride: { clashReason?, capacityReason? } }` for a classes import (#177): the reason for the file's
 * teacher and student clashes (roles of schedule.clash_override_roles) and for classes past their maximum.
 */
const CommitBody = z
  .object({
    syllabusMode: z.enum(SYLLABUS_IMPORT_MODES).optional(),
    classOverride: z
      .strictObject({ clashReason: z.enum(CLASH_OVERRIDE_REASON_CODES).optional(), capacityReason: z.enum(OVERRIDE_REASON_CODES).optional() })
      .optional(),
  })
  .strict();

async function readBody(request: Request) {
  // A tiny body: refuse a large one before reading it.
  if (Number(request.headers.get("content-length") ?? 0) > 1024) return CommitBody.safeParse(null);
  const text = await request.text();
  if (text.length > 1024) return CommitBody.safeParse(null);
  if (text.trim() === "") return CommitBody.safeParse({});
  try {
    return CommitBody.safeParse(JSON.parse(text));
  } catch {
    return CommitBody.safeParse(null);
  }
}

/** Foreign keys that keep a taught or reported lesson (0022). */
const LESSON_IN_USE = new Set(["class_session_syllabus_lesson_fk", "lesson_report_syllabus_lesson_fk"]);

/** unique_violation, serialization_failure, deadlock_detected. */
const RETRYABLE = new Set(["23505", "40001", "40P01"]);

/** SQLSTATE of a postgres error, also when wrapped by drizzle (`cause`). */
function sqlState(e: unknown): string | undefined {
  const err = e as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = err?.cause?.code ?? err?.code;
  return typeof code === "string" ? code : undefined;
}

function errorMessage(e: unknown): string {
  const err = e as { message?: unknown; cause?: { message?: unknown } } | null;
  const m = err?.cause?.message ?? err?.message;
  return typeof m === "string" ? m : "";
}

function constraintName(e: unknown): string | undefined {
  const err = e as { constraint_name?: unknown; cause?: { constraint_name?: unknown } } | null;
  const name = err?.cause?.constraint_name ?? err?.constraint_name;
  return typeof name === "string" ? name : undefined;
}

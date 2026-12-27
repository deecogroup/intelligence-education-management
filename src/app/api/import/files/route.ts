import { z } from "zod";
import { withTenant } from "@/db";
import { UPLOADABLE_IMPORT_KINDS } from "@/features/import/fields";
import { MAX_FILE_BYTES } from "@/features/import/parse";
import { parseErrorResponse } from "@/features/import/route-support";
import { importDeps, importWizardEnabled } from "@/features/import/runtime";
import { uploadImportFile } from "@/features/import/service";
import { isSameOriginRequest, requireStaffRoute } from "@/lib/auth";
import { limitUserRequest } from "@/lib/auth/user-request-limit";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute } from "@/lib/permissions";
import { authorizeImportAnywhere, authorizeImportKindSync } from "@/features/import/rights";

// Import wizard step 1: upload a file (multipart: "file", "branchId", optional "kind":
// "students" (default), "enrolments" (#30), "syllabus" (#91, with "courseId") or "payments" (#87,
// tuition rights and payments.record_roles instead of the import right)).
// 0007 order: signed-in staff (401) → same origin → input → role × branch (403, audited) → work.
// Never logs the file or its contents.
export function POST(request: Request) {
  return handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    if (!importWizardEnabled()) return errorResponse("not_found");
    // Mutating Route Handler: refuse pages of another origin, including other centers (0004 §7).
    // Not audited on purpose (see isSameOriginRequest()).
    if (!isSameOriginRequest(request.headers)) return errorResponse("auth.forbidden");
    // Roles that may not import anywhere are refused before the body is read.
    authorizeImportAnywhere(session, "write", { type: "import_job" });

    // Room for the multipart envelope on top of the file itself. A length is required so
    // that a chunked upload cannot stream an unbounded body into memory.
    const declared = Number(request.headers.get("content-length"));
    if (!request.headers.get("content-length") || !Number.isFinite(declared) || declared < 0) {
      return errorResponse("import.length_required");
    }
    if (declared > MAX_FILE_BYTES + 64 * 1024) return errorResponse("import.too_large");
    const limited = await limitUserRequest(request, session.ctx, "import");
    if (limited) return limited;

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return errorResponse("validation.invalid");
    }
    const file = form.get("file");
    const branchId = z.uuid().safeParse(form.get("branchId"));
    const kind = z.enum(UPLOADABLE_IMPORT_KINDS).default("students").safeParse(form.get("kind") ?? undefined);
    if (!(file instanceof File) || !branchId.success || !kind.success) {
      return errorResponse("validation.invalid");
    }
    // A syllabus import names the course it fills; other kinds take no course.
    const courseId = z.uuid().optional().safeParse(form.get("courseId") ?? undefined);
    if (!courseId.success || (kind.data === "syllabus") !== (courseId.data !== undefined)) {
      return errorResponse("validation.invalid");
    }
    // The branch sent by the client must be one of the user's (403 even if the UI was bypassed).
    authorizeImportKindSync(session, "write", kind.data, branchId.data, { type: "import_job" });
    if (file.size > MAX_FILE_BYTES) return errorResponse("import.too_large");

    const bytes = new Uint8Array(await file.arrayBuffer());
    const ctx = session.ctx;
    // Row-level security (withTenant) backstops tenant, branch and role on the job row.
    const result = await withTenant(ctx, (tx) =>
      uploadImportFile(importDeps(tx, request.headers), ctx, {
        branchId: branchId.data,
        kind: kind.data,
        courseId: courseId.data,
        fileName: file.name,
        contentType: file.type || "application/octet-stream",
        bytes,
      }),
    );
    if (!result.ok) return result.status === 404 ? errorResponse("not_found") : parseErrorResponse(result.error);
    return Response.json(result, { status: 201 });
  });
}

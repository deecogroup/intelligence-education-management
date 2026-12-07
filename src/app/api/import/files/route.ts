import { z } from "zod";
import { withTenant } from "@/db";
import { MAX_FILE_BYTES } from "@/features/import/parse";
import { importDeps, importWizardEnabled } from "@/features/import/runtime";
import { uploadImportFile } from "@/features/import/service";
import { isSameOriginRequest, requireStaffRoute } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { authorize, handleStaffRoute } from "@/lib/permissions";

// Import wizard step 1: upload a file (multipart: "file", "branchId").
// 0007 order: signed-in staff (401) → same origin → input → role × branch (403, audited) → work.
// Never logs the file or its contents.
export function POST(request: Request) {
  return handleStaffRoute(request, async () => {
    if (!importWizardEnabled()) return new Response(null, { status: 404 });
    const session = await requireStaffRoute();
    // Mutating Route Handler: refuse pages of another origin, including other centers (0004 §7).
    if (!isSameOriginRequest(request.headers)) return errorResponse("auth.forbidden");
    // Roles that may not import anywhere are refused before the body is read.
    authorize(session, "write", "import", undefined, { entity: { type: "import_job" } });

    // Room for the multipart envelope on top of the file itself. A length is required so
    // that a chunked upload cannot stream an unbounded body into memory.
    const declared = Number(request.headers.get("content-length"));
    if (!request.headers.get("content-length") || !Number.isFinite(declared)) return new Response(null, { status: 411 });
    if (declared > MAX_FILE_BYTES + 64 * 1024) return Response.json({ error: "tooLarge" }, { status: 413 });

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return Response.json({ error: "badRequest" }, { status: 400 });
    }
    const file = form.get("file");
    const branchId = z.uuid().safeParse(form.get("branchId"));
    if (!(file instanceof File) || !branchId.success) {
      return Response.json({ error: "badRequest" }, { status: 400 });
    }
    // The branch sent by the client must be one of the user's (403 even if the UI was bypassed).
    authorize(session, "write", "import", branchId.data, { entity: { type: "import_job" } });
    if (file.size > MAX_FILE_BYTES) return Response.json({ error: "tooLarge" }, { status: 413 });

    const bytes = new Uint8Array(await file.arrayBuffer());
    const ctx = session.ctx;
    // Row-level security (withTenant) backstops tenant, branch and role on the job row.
    const result = await withTenant(ctx, (tx) =>
      uploadImportFile(importDeps(tx, request.headers), ctx, {
        branchId: branchId.data,
        fileName: file.name,
        contentType: file.type || "application/octet-stream",
        bytes,
      }),
    );
    if (!result.ok) return Response.json({ error: result.error }, { status: result.error === "tooLarge" ? 413 : 400 });
    return Response.json(result, { status: 201 });
  });
}

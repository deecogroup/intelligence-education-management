import { z } from "zod";
import { withTenant } from "@/db";
import { MAX_FILE_BYTES } from "@/features/import/parse";
import { importDeps, importWizardEnabled } from "@/features/import/runtime";
import { uploadImportFile } from "@/features/import/service";
import { getSession, isSameOriginRequest } from "@/lib/auth";

// Import wizard step 1: upload a file (multipart: "file", "branchId").
// Never logs the file or its contents.
export async function POST(request: Request) {
  if (!importWizardEnabled()) return new Response(null, { status: 404 });
  // Mutating Route Handler: refuse pages of another origin, including other centers (0004 §7).
  if (!isSameOriginRequest(request.headers)) return Response.json({ error: "forbidden" }, { status: 403 });
  const session = await getSession();
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });
  const ctx = session.ctx;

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
  const branchId = form.get("branchId");
  if (!(file instanceof File) || typeof branchId !== "string" || !z.uuid().safeParse(branchId).success) {
    return Response.json({ error: "badRequest" }, { status: 400 });
  }
  if (file.size > MAX_FILE_BYTES) return Response.json({ error: "tooLarge" }, { status: 413 });

  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await withTenant(ctx, (tx) =>
    uploadImportFile(importDeps(tx, request.headers), ctx, {
      branchId,
      fileName: file.name,
      contentType: file.type || "application/octet-stream",
      bytes,
    }),
  );
  if (!result.ok) {
    return result.status === 403
      ? Response.json({ error: "forbidden" }, { status: 403 })
      : Response.json({ error: result.error }, { status: result.error === "tooLarge" ? 413 : 400 });
  }
  return Response.json(result, { status: 201 });
}

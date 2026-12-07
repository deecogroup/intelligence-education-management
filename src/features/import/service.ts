import type { FileStorage } from "@/lib/storage";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { checkMapping, headerSignature, suggestMapping, type ColumnMapping, type MappingProblem } from "./mapping";
import { parsePreview, ParseError, type ParseErrorCode, type Preview } from "./parse";
import type { ImportRepository } from "./repository";

export type ImportDeps = {
  storage: FileStorage;
  repo: ImportRepository;
  newId: () => string;
  now: () => Date;
};

// Permission checks (issue #6): authorize() throws ForbiddenError when the role may not import
// or the branch is not one of the user's; the Route Handler answers 403 and audits it.

export type UploadResult =
  | { ok: true; jobId: string; preview: Preview; mapping: ColumnMapping; mappingSource: "saved" | "suggested" }
  | { ok: false; status: 400; error: ParseErrorCode };

/** Step 1: store the file privately, read the preview, and suggest a mapping. */
export async function uploadImportFile(
  deps: ImportDeps,
  ctx: PermissionContext,
  input: { branchId: string; fileName: string; contentType: string; bytes: Uint8Array },
): Promise<UploadResult> {
  authorize(ctx, "write", "import", input.branchId, { entity: { type: "import_job" } });

  let preview: Preview;
  try {
    preview = parsePreview(input.fileName, input.bytes);
  } catch (e) {
    if (e instanceof ParseError) return { ok: false, status: 400, error: e.code };
    throw e;
  }

  const jobId = deps.newId();
  // The key holds ids only, never the original file name (which may contain personal data).
  const fileKey = `tenants/${ctx.tenantId}/branches/${input.branchId}/imports/${jobId}`;
  await deps.repo.createJob({
    id: jobId,
    tenantId: ctx.tenantId,
    branchId: input.branchId,
    createdBy: ctx.userId,
    fileKey,
    fileName: input.fileName,
    headers: preview.headers,
    totalRows: preview.totalRows,
    createdAt: deps.now(),
  });

  const saved = await deps.repo.findMapping(ctx.tenantId, input.branchId, headerSignature(preview.headers));
  // The file is written last, so a failed database write leaves no file without a job.
  await deps.storage.put(fileKey, input.bytes, {
    tenantId: ctx.tenantId,
    branchId: input.branchId,
    contentType: input.contentType,
    byteLength: input.bytes.byteLength,
  });
  return saved
    ? { ok: true, jobId, preview, mapping: saved.mapping, mappingSource: "saved" }
    : { ok: true, jobId, preview, mapping: suggestMapping(preview.headers), mappingSource: "suggested" };
}

export type SaveMappingResult =
  | { ok: true }
  | { ok: false; status: 404 | 409 }
  | { ok: false; status: 422; problem: MappingProblem };

/**
 * Step 2: save the mapping on the job, and for the job's tenant and branch so that it is
 * suggested for later files with the same headers.
 */
export async function saveImportMapping(
  deps: ImportDeps,
  ctx: PermissionContext,
  input: { jobId: string; mapping: readonly unknown[] },
): Promise<SaveMappingResult> {
  // Roles that never import get 403 before the lookup (row-level security would hide the job,
  // which would answer 404). Without a branch, authorize() checks the role and any branch.
  authorize(ctx, "write", "import", null, { entity: { type: "import_job", id: input.jobId } });
  const job = await deps.repo.getJob(ctx.tenantId, input.jobId);
  if (!job) return { ok: false, status: 404 };
  // The branch comes from the stored job, never from the client (0007 step 3).
  authorize(ctx, "write", "import", job.branchId, { entity: { type: "import_job", id: job.id } });
  if (job.status !== "mapping" && job.status !== "validated") return { ok: false, status: 409 };

  const problem = checkMapping(job.headers, input.mapping);
  if (problem) return { ok: false, status: 422, problem };

  // The job keeps the mapping it will be checked with (#27); a later file with the same
  // headers in this branch gets it suggested. A job past the check step cannot be remapped.
  if (!(await deps.repo.setJobMapping(ctx.tenantId, job.id, input.mapping as ColumnMapping))) {
    return { ok: false, status: 409 };
  }
  await deps.repo.saveMapping({
    tenantId: ctx.tenantId,
    branchId: job.branchId,
    headerSignature: headerSignature(job.headers),
    headers: job.headers,
    mapping: input.mapping as ColumnMapping,
    updatedBy: ctx.userId,
    updatedAt: deps.now(),
  });
  return { ok: true };
}

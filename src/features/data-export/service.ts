// The owner's data export, request side (issue #181, ADR 0018, architecture.md §4 "Migrated: data
// export"). Rules:
// - Owner only (permission resource `data_export`): every other role is refused (403,
//   permission.denied audited) before anything is read; the database says the same.
// - One export in progress per center (partial unique index): a second request answers
//   `data_export.in_progress` (409) with the running export's id.
// - The row, its build job and the `data_export.requested` audit entry commit together.
// - The list holds no storage key: downloads go through the route, which checks status and expiry.
import { desc, eq, sql } from "drizzle-orm";
import { dataExport, type DataExportError, type DataExportStatus, type RequestContext, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize } from "@/lib/permissions/map";
import { appDataExportJobSender, type DataExportJobSender } from "./jobs";

export type DataExportServiceDeps = { tx: Tx; request?: AuditRequest; /** Tests: where the build job goes. */ jobs?: DataExportJobSender };
type PermissionContext = Extract<RequestContext, { role: string }>;

const entity = (id?: string) => ({ entity: { type: "data_export" as const, id } });

/** How many past exports the screen lists. */
export const DATA_EXPORT_LIST_LIMIT = 20;

type PgError = { code?: string; constraint_name?: string; constraint?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};
const IN_PROGRESS_INDEX = "data_export_tenant_in_progress_key";

/** Files a request to export everything and its build job. Owner only. */
export async function requestDataExport(deps: DataExportServiceDeps, ctx: PermissionContext): Promise<Result<{ exportId: string }>> {
  authorize(ctx, "write", "data_export", null, entity());
  const { tx } = deps;
  let exportId: string;
  try {
    // A savepoint, so the unique violation answers a 409 instead of aborting the request's transaction.
    exportId = await tx.transaction(async (sp) => {
      const [row] = await sp.insert(dataExport).values({ tenantId: ctx.tenantId, requestedBy: ctx.userId }).returning({ id: dataExport.id });
      return row.id;
    });
  } catch (e) {
    const c = pgError(e);
    if (c.code === "23505" && (c.constraint_name ?? c.constraint) === IN_PROGRESS_INDEX) {
      const [existing] = await tx
        .select({ id: dataExport.id })
        .from(dataExport)
        .where(sql`${dataExport.status} in ('queued', 'running')`)
        .limit(1);
      return fail("data_export.in_progress", existing ? { meta: { exportId: existing.id } } : {});
    }
    throw e;
  }
  await writeAudit(tx, { action: "data_export.requested", entityType: "data_export", entityId: exportId, branchId: null, metadata: {}, request: deps.request });
  await (deps.jobs ?? appDataExportJobSender()).sendBuild(tx, { tenantId: ctx.tenantId, exportId, requestedBy: ctx.userId });
  return ok({ exportId });
}

export type DataExportRow = {
  id: string;
  status: DataExportStatus;
  requestedBy: string;
  createdAt: string;
  finishedAt: string | null;
  expiresAt: string | null;
  byteSize: number | null;
  tableCount: number | null;
  fileCount: number | null;
  errorCode: DataExportError | null;
  /** Ready and not past its expiry: the download button works. */
  downloadable: boolean;
};

/** The center's exports, newest first, at most DATA_EXPORT_LIST_LIMIT. Owner only. */
export async function listDataExports(deps: Pick<DataExportServiceDeps, "tx">, ctx: PermissionContext, now: Date = new Date()): Promise<Result<DataExportRow[]>> {
  authorize(ctx, "read", "data_export", null, entity());
  const rows = await deps.tx
    .select()
    .from(dataExport)
    .where(eq(dataExport.tenantId, ctx.tenantId))
    .orderBy(desc(dataExport.createdAt), desc(dataExport.id))
    .limit(DATA_EXPORT_LIST_LIMIT);
  return ok(
    rows.map((r) => ({
      id: r.id,
      status: r.status,
      requestedBy: r.requestedBy,
      createdAt: r.createdAt.toISOString(),
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
      byteSize: r.byteSize,
      tableCount: r.tableCount,
      fileCount: r.fileCount,
      errorCode: r.errorCode,
      downloadable: r.status === "ready" && r.expiresAt !== null && r.expiresAt.getTime() > now.getTime(),
    })),
  );
}

// The owner's data export jobs (issue #181, ADR 0018 §4, architecture.md §4 "Migrated: data
// export"). `data_export.build` builds one export; `data_export.cleanup` runs hourly. No "server-only":
// the worker runs under tsx outside Next.
//
// Build: the system actor marks the export `running`, checks the requester is still an active
// owner (revoked access applies to queued work, ADR 0006 §4), reads every exported table in one
// snapshot as that owner (a read-only REPEATABLE READ transaction), stores the ZIP through the
// storage adapter and, in one system-actor transaction, files the `data_export_ready` email,
// marks the export `ready` (24 hours) and audits `data_export.completed`. Never log table
// contents, file names or personal data: an error is reported by its class name.
import { and, eq, sql } from "drizzle-orm";
import { appUser, dataExport, tenant, TenantNotActiveError, withSystemActor, withTenantSnapshot, type DataExportError, type Tx } from "@/db";
import type { SystemContext, UserContext } from "@/db/context";
import { DATA_EXPORT_TTL_HOURS } from "@/db/schema";
import { buildExportZip, ExportTooLargeError } from "@/features/data-export/build";
import { writeAudit } from "@/lib/audit/write";
import { env } from "@/lib/env";
import { DATA_EXPORT_STUCK_HOURS, type DataExportPayload } from "@/lib/messaging/queue/queues";
import { enqueueStaffMessage } from "@/lib/messaging/staff-message/enqueue";
import type { StaffJobSender } from "@/lib/messaging/staff-message/jobs";
import { fileStorage, type FileStorage } from "@/lib/storage";
import vi from "../../messages/vi.json";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type DataExportDeps = {
  /** Tests: a transaction or another database handle (default: the app's). */
  db?: Db;
  storage?: FileStorage;
  /** Tests: where the email's delivery job goes. */
  staffJobs?: StaffJobSender;
  now?: () => Date;
  maxBytes?: number;
  pageSize?: number;
  /** Tests: limit the tables read. */
  tables?: readonly string[];
};

/** `ready` and `failed` are the outcomes of this run; `skipped`: nothing to do (a repeated delivery, an inactive center). */
export type DataExportOutcome = "ready" | "failed" | "skipped";

/** The key of the ZIP in storage (data_export_storage_key_check). */
export const dataExportKey = (tenantId: string, exportId: string) => `tenants/${tenantId}/exports/${exportId}`;

const errorClass = (e: unknown) => (e instanceof Error ? e.constructor.name : typeof e);

/** Marks the export failed and audits it; only from `queued` or `running` (a final state is left alone). */
async function failExport(tx: Tx, exportId: string, errorCode: DataExportError): Promise<boolean> {
  const rows = await tx
    .update(dataExport)
    .set({ status: "failed", errorCode, finishedAt: sql`now()` })
    .where(and(eq(dataExport.id, exportId), sql`${dataExport.status} in ('queued', 'running')`))
    .returning({ id: dataExport.id });
  if (rows.length === 0) return false;
  await writeAudit(tx, { action: "data_export.failed", entityType: "data_export", entityId: exportId, branchId: null, metadata: { errorCode }, actor: { type: "system" } });
  return true;
}

type Started =
  | { kind: "skip" }
  | { kind: "failed" }
  | { kind: "run"; centerName: string; branchIds: string[] };

/**
 * Builds one export. `lastAttempt`: this is the job's final retry, so an unexpected error ends the
 * export as `failed` / `internal_error`; otherwise it is rethrown and pg-boss retries (the job starts
 * again from `running`).
 */
export async function buildDataExport(
  deps: DataExportDeps,
  payload: DataExportPayload,
  options: { lastAttempt?: boolean } = {},
): Promise<DataExportOutcome> {
  const { tenantId, exportId } = payload;
  const db = deps.db;
  const storage = deps.storage ?? fileStorage();
  const now = deps.now ?? (() => new Date());

  try {
    // 1 and 2: lock the row, mark it running, check the requester.
    const started = await withSystemActor(
      tenantId,
      async (tx, ctx: SystemContext): Promise<Started> => {
        const [row] = await tx.select().from(dataExport).where(and(eq(dataExport.tenantId, tenantId), eq(dataExport.id, exportId))).for("update");
        // Unknown id, another requester than the row's (a forged job) or an export already settled (a repeated delivery).
        if (!row || row.requestedBy !== payload.requestedBy || !["queued", "running"].includes(row.status)) return { kind: "skip" };
        await tx.update(dataExport).set({ status: "running", startedAt: sql`now()` }).where(eq(dataExport.id, exportId));
        const [requester] = await tx
          .select({ status: appUser.status, role: appUser.role })
          .from(appUser)
          .where(and(eq(appUser.tenantId, tenantId), eq(appUser.id, row.requestedBy)));
        if (requester?.status !== "active" || requester.role !== "owner") {
          await failExport(tx, exportId, "requester_not_owner");
          return { kind: "failed" };
        }
        const [t] = await tx.select({ name: tenant.name }).from(tenant).where(eq(tenant.id, tenantId));
        return { kind: "run", centerName: t?.name ?? "", branchIds: ctx.branchIds };
      },
      db,
    );
    if (started.kind === "skip") return "skipped";
    if (started.kind === "failed") return "failed";

    // 3 to 6: read everything as the requesting owner, in one snapshot.
    const ownerCtx: UserContext = { actorType: "user", tenantId, userId: payload.requestedBy, role: "owner", branchIds: started.branchIds };
    const maxBytes = deps.maxBytes ?? env().DATA_EXPORT_MAX_BYTES;
    let built: Awaited<ReturnType<typeof buildExportZip>>;
    try {
      built = await withTenantSnapshot(
        ownerCtx,
        (tx) =>
          buildExportZip(tx, {
            exportId,
            tenantId,
            centerName: started.centerName,
            now: now(),
            storage,
            maxBytes,
            readme: vi.dataExport.readme.replaceAll("{hours}", String(DATA_EXPORT_TTL_HOURS)).replaceAll("\n", "\r\n"),
            pageSize: deps.pageSize,
            tables: deps.tables,
          }),
        db,
      );
    } catch (e) {
      if (!(e instanceof ExportTooLargeError)) throw e;
      await withSystemActor(tenantId, (tx) => failExport(tx, exportId, "too_large"), db);
      return "failed";
    }

    // 7: store the ZIP.
    const key = dataExportKey(tenantId, exportId);
    await storage.put(key, built.bytes, { tenantId, contentType: "application/zip", byteLength: built.bytes.length });

    // 8: the email, ready (24 hours) and the audit entry, in one transaction.
    await withSystemActor(
      tenantId,
      async (tx, ctx) => {
        const staffMessageId = await enqueueStaffMessage(tx, ctx, { type: "data_export_ready", userId: payload.requestedBy }, deps.staffJobs);
        await tx
          .update(dataExport)
          .set({
            status: "ready",
            storageKey: key,
            byteSize: built.bytes.length,
            tableCount: built.tableCount,
            fileCount: built.fileCount,
            staffMessageId,
            finishedAt: sql`now()`,
            expiresAt: sql`now() + make_interval(hours => ${DATA_EXPORT_TTL_HOURS})`,
          })
          .where(eq(dataExport.id, exportId));
        await writeAudit(tx, {
          action: "data_export.completed",
          entityType: "data_export",
          entityId: exportId,
          branchId: null,
          metadata: { tableCount: built.tableCount, fileCount: built.fileCount, byteSize: built.bytes.length },
          actor: { type: "system" },
        });
      },
      db,
    );
    return "ready";
  } catch (e) {
    // A center that is no longer active: nothing can be done for it.
    if (e instanceof TenantNotActiveError) return "skipped";
    if (!options.lastAttempt) throw e;
    // Final retry: end the export, and remove a stored ZIP that never became ready.
    await storage.delete(tenantId, dataExportKey(tenantId, exportId)).catch(() => undefined);
    await withSystemActor(tenantId, (tx) => failExport(tx, exportId, "internal_error"), db).catch(() => {
      throw e;
    });
    return "failed";
  }
}

// ---------------------------------------------------------------------------------------------
// Cleanup (hourly)
// ---------------------------------------------------------------------------------------------

export type CleanupTotals = { expired: number; failed: number };
const ZERO: CleanupTotals = { expired: 0, failed: 0 };

/**
 * One center: deletes the file of every `ready` export past its expiry and marks it `expired`; fails
 * `queued` and `running` exports older than DATA_EXPORT_STUCK_HOURS (`internal_error`), so the
 * one-in-progress rule cannot block the center for ever. An inactive center is skipped (zero).
 */
export async function cleanupDataExportsTenant(
  tenantId: string,
  deps: Pick<DataExportDeps, "db" | "storage" | "now"> = {},
): Promise<CleanupTotals> {
  const storage = deps.storage ?? fileStorage();
  // The database's clock, unless a test moves time on.
  const clock = deps.now ? sql`${deps.now().toISOString()}::timestamptz` : sql`now()`;
  try {
    return await withSystemActor(
      tenantId,
      async (tx) => {
        const total = { ...ZERO };
        const due = await tx
          .select({ id: dataExport.id, key: dataExport.storageKey })
          .from(dataExport)
          .where(and(eq(dataExport.tenantId, tenantId), eq(dataExport.status, "ready"), sql`${dataExport.expiresAt} <= ${clock}`))
          .for("update");
        for (const row of due) {
          // The object first: if the delete fails the row stays `ready` and the next run tries again.
          if (row.key) await storage.delete(tenantId, row.key);
          await tx.update(dataExport).set({ status: "expired", storageKey: null }).where(eq(dataExport.id, row.id));
          total.expired += 1;
        }
        const stuck = await tx
          .select({ id: dataExport.id })
          .from(dataExport)
          .where(
            and(
              eq(dataExport.tenantId, tenantId),
              sql`((${dataExport.status} = 'queued' and ${dataExport.createdAt} < ${clock} - make_interval(hours => ${DATA_EXPORT_STUCK_HOURS}))
                or (${dataExport.status} = 'running' and ${dataExport.startedAt} < ${clock} - make_interval(hours => ${DATA_EXPORT_STUCK_HOURS})))`,
            ),
          )
          .for("update");
        for (const row of stuck) if (await failExport(tx, row.id, "internal_error")) total.failed += 1;
        return total;
      },
      deps.db,
    );
  } catch (e) {
    if (e instanceof TenantNotActiveError) return { ...ZERO };
    throw e;
  }
}

/** Every center in turn; a failing center is reported (class name only) and the next one runs. */
export async function cleanupDataExports(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  one: (tenantId: string) => Promise<CleanupTotals> = (id) => cleanupDataExportsTenant(id),
): Promise<CleanupTotals> {
  const total = { ...ZERO };
  for (const tenantId of tenantIds) {
    try {
      const r = await one(tenantId);
      total.expired += r.expired;
      total.failed += r.failed;
    } catch (e) {
      onError(tenantId, errorClass(e));
    }
  }
  return total;
}

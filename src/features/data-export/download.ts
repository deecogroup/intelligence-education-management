// The download side of the owner's data export (issue #181, ADR 0018 §5): the status checks and the
// file name. No "server-only": unit tests import it.
import { and, eq } from "drizzle-orm";
import { dataExport, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";

export type DownloadTarget =
  | { kind: "not_found" }
  | { kind: "not_ready" }
  | { kind: "expired" }
  | { kind: "ok"; storageKey: string };

/**
 * Reads the export (RLS hides another center's, and everyone but the owner's) and, when it can be
 * downloaded, writes `data_export.downloaded` in the same transaction. Unknown or invisible id:
 * `not_found`; not `ready` (queued, running, failed, expired by the cleanup job): `not_ready` or `expired`;
 * `ready` but past `expires_at` (the cleanup job has not run yet): `expired`. Nothing is audited
 * for a refusal here (the permission refusal is audited by the entry point).
 */
export async function claimDownload(tx: Tx, tenantId: string, exportId: string, request: AuditRequest, now: Date = new Date()): Promise<DownloadTarget> {
  const [row] = await tx.select().from(dataExport).where(and(eq(dataExport.tenantId, tenantId), eq(dataExport.id, exportId)));
  if (!row) return { kind: "not_found" };
  if (row.status === "expired") return { kind: "expired" };
  if (row.status !== "ready" || !row.storageKey || !row.expiresAt) return { kind: "not_ready" };
  if (row.expiresAt.getTime() <= now.getTime()) return { kind: "expired" };
  await writeAudit(tx, { action: "data_export.downloaded", entityType: "data_export", entityId: row.id, branchId: null, metadata: {}, request });
  return { kind: "ok", storageKey: row.storageKey };
}

/** `du-lieu-<subdomain>-<yyyyMMdd>.zip`: ASCII only, the date in the center's time zone (`YYYY-MM-DD` in). */
export function exportFileName(host: string | null, today: string): string {
  const label = (host ?? "").split(".")[0]!.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 63);
  return `du-lieu-${label || "trung-tam"}-${today.replaceAll("-", "")}.zip`;
}

import { and, eq, inArray } from "drizzle-orm";
import { importJob, importMapping, type Tx } from "@/db";
import type { ColumnMapping } from "./mapping";

// Persistence for import jobs and saved column mappings (tables import_job and
// import_mapping, schema v2 #25). The database repository is built per request from a
// transaction opened by withTenant(), so row-level security limits it to the caller's tenant,
// branches and role; the tenantId arguments are an extra filter. The memory repository backs
// unit tests only.

export type ImportJob = {
  id: string;
  tenantId: string;
  branchId: string;
  createdBy: string;
  /** "mapping" until the check (#27) runs; later statuses come with the check and commit stories. */
  status: "mapping" | "validated" | "committed" | "undone" | "failed" | "cancelled";
  fileKey: string;
  fileName: string;
  headers: string[];
  totalRows: number;
  /** Mapping chosen for this job, once saved. */
  mapping: ColumnMapping | null;
  createdAt: Date;
};

export type NewImportJob = Omit<ImportJob, "status" | "mapping">;

export type SavedMapping = {
  tenantId: string;
  branchId: string;
  headerSignature: string;
  headers: string[];
  mapping: ColumnMapping;
  updatedBy: string;
  updatedAt: Date;
};

export interface ImportRepository {
  createJob(job: NewImportJob): Promise<void>;
  getJob(tenantId: string, id: string): Promise<ImportJob | null>;
  /** Stores the mapping on the job; false when the job is not in the "mapping" or "validated" step. */
  setJobMapping(tenantId: string, id: string, mapping: ColumnMapping): Promise<boolean>;
  findMapping(tenantId: string, branchId: string, headerSignature: string): Promise<SavedMapping | null>;
  saveMapping(mapping: SavedMapping): Promise<void>;
}

const EDITABLE: readonly ImportJob["status"][] = ["mapping", "validated"];

export class MemoryImportRepository implements ImportRepository {
  private jobs = new Map<string, ImportJob>();
  private mappings = new Map<string, SavedMapping>();

  async createJob(job: NewImportJob) {
    this.jobs.set(job.id, { ...job, status: "mapping", mapping: null });
  }

  async getJob(tenantId: string, id: string) {
    const job = this.jobs.get(id);
    return job && job.tenantId === tenantId ? { ...job } : null;
  }

  async setJobMapping(tenantId: string, id: string, mapping: ColumnMapping) {
    const job = this.jobs.get(id);
    if (!job || job.tenantId !== tenantId || !EDITABLE.includes(job.status)) return false;
    // A new mapping invalidates an earlier check.
    this.jobs.set(id, { ...job, mapping: [...mapping], status: "mapping" });
    return true;
  }

  async findMapping(tenantId: string, branchId: string, headerSignature: string) {
    return this.mappings.get(`${tenantId}\n${branchId}\n${headerSignature}`) ?? null;
  }

  async saveMapping(m: SavedMapping) {
    this.mappings.set(`${m.tenantId}\n${m.branchId}\n${m.headerSignature}`, m);
  }
}

export class DbImportRepository implements ImportRepository {
  constructor(private readonly tx: Tx) {}

  async createJob(job: NewImportJob) {
    await this.tx.insert(importJob).values({
      id: job.id,
      tenantId: job.tenantId,
      branchId: job.branchId,
      createdBy: job.createdBy,
      status: "mapping",
      fileKey: job.fileKey,
      fileName: job.fileName,
      headers: job.headers,
      totalRows: job.totalRows,
      createdAt: job.createdAt,
    });
  }

  async getJob(tenantId: string, id: string): Promise<ImportJob | null> {
    const [row] = await this.tx
      .select()
      .from(importJob)
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, id)));
    if (!row) return null;
    return {
      id: row.id,
      tenantId: row.tenantId,
      branchId: row.branchId,
      createdBy: row.createdBy,
      status: row.status,
      fileKey: row.fileKey,
      fileName: row.fileName,
      headers: row.headers,
      totalRows: row.totalRows,
      mapping: (row.mapping as ColumnMapping | null) ?? null,
      createdAt: row.createdAt,
    };
  }

  async setJobMapping(tenantId: string, id: string, mapping: ColumnMapping) {
    // Row-level security and the status guard decide; only jobs still being prepared change.
    const updated = await this.tx
      .update(importJob)
      .set({ mapping, status: "mapping", summary: null })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, id), inEditable()))
      .returning({ id: importJob.id });
    return updated.length === 1;
  }

  async findMapping(tenantId: string, branchId: string, headerSignature: string): Promise<SavedMapping | null> {
    const [row] = await this.tx
      .select()
      .from(importMapping)
      .where(
        and(
          eq(importMapping.tenantId, tenantId),
          eq(importMapping.branchId, branchId),
          eq(importMapping.headerSignature, headerSignature),
        ),
      );
    if (!row) return null;
    return {
      tenantId: row.tenantId,
      branchId: row.branchId,
      headerSignature: row.headerSignature,
      headers: row.headers,
      mapping: row.mapping as ColumnMapping,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
    };
  }

  async saveMapping(m: SavedMapping) {
    await this.tx
      .insert(importMapping)
      .values({
        tenantId: m.tenantId,
        branchId: m.branchId,
        headerSignature: m.headerSignature,
        headers: m.headers,
        mapping: m.mapping,
        updatedBy: m.updatedBy,
      })
      .onConflictDoUpdate({
        target: [importMapping.tenantId, importMapping.branchId, importMapping.headerSignature],
        set: { headers: m.headers, mapping: m.mapping, updatedBy: m.updatedBy },
      });
  }
}

function inEditable() {
  return inArray(importJob.status, [...EDITABLE]);
}
